"""PythonサービスをConsulへ定期登録し、結果と終了時の解除を診断ログへ残す。"""

import atexit
import logging
import socket
import time
from datetime import UTC, datetime
from logging import Logger
from threading import Thread
from typing import Any

from consul import Check, Consul

from .runtime_diagnostics import failure_fields


class ServiceDiscoveryReporter(Thread):
    """Consul登録を30秒ごとに更新し、失敗しても次の周期に再試行する。"""

    def __init__(
        self,
        worker_type: str,
        consul_host: str,
        consul_port: int,
        public_bind_host: str,
        public_bind_port: int,
    ) -> None:
        """登録先と公開側の設定を保持する。資格情報や接続例外の本文はログへ出さない。"""
        super().__init__(daemon=True)
        self.__logger: Logger = logging.getLogger(
            "sincro." + self.__class__.__name__ + f".{worker_type}",
        )
        self.__consul_host: str = consul_host
        self.__consul_port: int = consul_port
        self.__consul: Consul = Consul(host=self.__consul_host, port=self.__consul_port)
        self.__public_bind_host: str = public_bind_host
        self.__public_bind_port: int = public_bind_port
        self.__worker_type: str = worker_type
        self.__reserved_ids: set[str] = set()

        self.__last_id: str | None = None
        self.__failed = False
        self.__count = 0
        self.__first = self.__last = ""
        self.__started = 0.0

    def run(self) -> None:
        """登録を30秒ごとに試み、障害を記録して次の周期で再試行する。"""
        while True:
            try:
                service_id = self.__register()
            except Exception as error:  # noqa: BLE001 - 登録障害は次の周期で再試行する。
                self.__flush()
                self.__failed = True
                self.__log("register", "failed", **failure_fields(error))
            else:
                self.__success(service_id)
            time.sleep(30)

    def __log(self, stage: str, outcome: str, **fields: object) -> None:
        """サービス名と操作だけで照合できるよう、登録先のIPやIDを出力から除く。"""
        self.__logger.log(
            logging.WARNING if outcome == "failed" else logging.INFO,
            {
                "event": "service_discovery",
                "peer": "consul",
                "target_service": self.__worker_type,
                "stage": stage,
                "outcome": outcome,
                **fields,
            },
        )

    def __success(self, service_id: str) -> None:
        """初回・変更・復旧を個別に出し、同じ登録先への更新だけを5分単位で数える。"""
        if self.__failed or self.__last_id != service_id:
            self.__flush()
            change = (
                "initial"
                if self.__last_id is None
                else "address_changed"
                if self.__last_id != service_id
                else "unchanged"
            )
            self.__log(
                "register", "recovered" if self.__failed else "success", change=change
            )
            self.__last_id = service_id
            self.__failed = False
            return
        now = time.monotonic()
        self.__last = datetime.now(UTC).isoformat()
        if not self.__count:
            self.__started = now
            self.__first = self.__last
        self.__count += 1
        if now - self.__started >= 300:
            self.__flush()

    def __flush(self) -> None:
        if self.__count:
            self.__log(
                "register",
                "summary",
                success_count=self.__count,
                period_start=self.__first,
                period_end=self.__last,
            )
            self.__count = 0

    def __register(self) -> str:
        """現在IPを登録し、成功した場合だけ終了時の解除を予約する。"""
        new_ip_address: str = self.__ip_address()
        new_service_id = f"{self.__worker_type}_{self.__public_bind_host}_{new_ip_address}:{self.__public_bind_port}"

        check: dict[str, Any] = Check.http(
            # JSONResponse({"sessions": セッション数(int)})
            # self.public_bind_hostを用いると、IPアドレスが変更された場合でも
            # 新ノード宛てとして名前解決できてしまい、checkがpassしてしまう
            f"http://{new_ip_address}:{self.__public_bind_port}/api/v1/{self.__worker_type}/statuses",
            # agentがチェックする間隔
            interval="10s",
            # agentからの接続タイムアウト
            timeout="5s",
            # criticalになってから自動的にderegisterされるまでの時間
            deregister="10m",
        )

        self.__consul.agent.service.register(
            self.__worker_type,
            service_id=new_service_id,
            # ここでホスト名をそのまま渡すと、consulのDNSサーバーが
            # リバースプロキシに解決できないcnameレコードを返してしまう。
            address=new_ip_address,
            port=self.__public_bind_port,
            check=check,
        )
        self.__reserve_deregister(new_service_id)
        return new_service_id

    def __deregister(self, target_service_id: str) -> None:
        """予約したIDを解除する。失敗しても終了を続け、Consulの期限付き解除に委ねる。"""
        try:
            self.__consul.agent.service.deregister(service_id=target_service_id)
        except Exception as error:  # noqa: BLE001 - 他のIDの解除処理を続行する。
            self.__log("deregister", "failed", **failure_fields(error))
        else:
            self.__log("deregister", "success")

    def __reserve_deregister(self, target_service_id: str) -> None:
        """登録スレッドが初回成功時だけ予約し、IP変更前のIDも終了時に解除する。"""
        if target_service_id not in self.__reserved_ids:
            atexit.register(self.__deregister, target_service_id)
            self.__reserved_ids.add(target_service_id)

    def __ip_address(self) -> str:
        return socket.gethostbyname(self.__public_bind_host)
