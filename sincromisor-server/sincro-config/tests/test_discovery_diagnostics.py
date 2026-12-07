"""Consul停止・復旧・候補なしを区別し、接続先や例外本文を診断へ複製しない。"""

import logging
from unittest.mock import MagicMock, call, patch

import pytest
from requests.exceptions import ConnectionError
from sincro_config.ServiceDiscoveryReferrer import (
    ServiceDiscoveryReferrer,
    ServiceDiscoveryReferrerError,
)
from sincro_config.ServiceDiscoveryReporter import ServiceDiscoveryReporter


def test_discovery_failure_and_recovery(caplog):
    """通信失敗を登録成功や候補なしと誤認せず、次の周期で再登録する。"""
    caplog.set_level(logging.INFO)
    consul = MagicMock()
    with patch("sincro_config.ServiceDiscoveryReporter.Consul", return_value=consul):
        reporter = ServiceDiscoveryReporter(
            "SpeechRecognizer", "localhost", 8500, "localhost", 8000
        )
    consul.agent.service.register.side_effect = [
        ConnectionError("private-url-token"),
        None,
    ]
    with (
        patch(
            "sincro_config.ServiceDiscoveryReporter.socket.gethostbyname",
            return_value="127.0.0.1",
        ),
        patch("sincro_config.ServiceDiscoveryReporter.atexit.register") as reserve,
        patch(
            "sincro_config.ServiceDiscoveryReporter.time.sleep",
            side_effect=[None, KeyboardInterrupt],
        ),
        pytest.raises(KeyboardInterrupt),
    ):
        reporter.run()
    rows = [record.msg for record in caplog.records if isinstance(record.msg, dict)]
    assert [row["outcome"] for row in rows] == [
        "failed",
        "recovered",
    ]
    assert rows[0]["reason"] == "connection_failed"
    assert reserve.call_count == 1
    consul.agent.service.deregister.side_effect = ConnectionError("private-url-token")
    reserve.call_args.args[0]("test-id")
    with patch("sincro_config.ServiceDiscoveryReferrer.Consul", return_value=consul):
        referrer = ServiceDiscoveryReferrer("localhost", 8500)
    consul.health.service.side_effect = [ConnectionError("private-url-token"), (1, [])]
    with pytest.raises(ServiceDiscoveryReferrerError):
        referrer.get_random_worker("SpeechRecognizer")
    assert referrer.get_random_worker("SpeechRecognizer") is None
    assert caplog.records[-1].msg["reason"] == "no_passing_instances"
    assert "private-" not in repr([record.msg for record in caplog.records])


def test_each_registered_id_is_deregistered_once():
    """失敗後の再試行、同じIPの更新、IP変更に対して予約した実引数を検査する。"""
    consul = MagicMock()
    ips = ["127.0.0.1", "127.0.0.1", "127.0.0.1", "127.0.0.2"]
    with patch("sincro_config.ServiceDiscoveryReporter.Consul", return_value=consul):
        reporter = ServiceDiscoveryReporter("Worker", "localhost", 8500, "worker", 8000)
    service = consul.agent.service
    service.register.side_effect = [ConnectionError(), None, None, None]
    with (
        patch(
            "sincro_config.ServiceDiscoveryReporter.socket.gethostbyname",
            side_effect=ips,
        ),
        patch("sincro_config.ServiceDiscoveryReporter.atexit.register") as reserve,
        patch("sincro_config.ServiceDiscoveryReporter.time.sleep") as sleep,
    ):
        counts = []

        def next_cycle(_):
            counts.append(reserve.call_count)
            if len(counts) == len(ips):
                raise KeyboardInterrupt

        sleep.side_effect = next_cycle
        with pytest.raises(KeyboardInterrupt):
            reporter.run()
    ids = [f"Worker_worker_{ip}:8000" for ip in ips]
    assert [c.kwargs["service_id"] for c in service.register.call_args_list] == ids
    assert counts == [0, 1, 1, 2]
    for callback, service_id in (c.args for c in reserve.call_args_list):
        callback(service_id)
    assert service.deregister.call_args_list == [
        call(service_id=ids[0]),
        call(service_id=ids[-1]),
    ]


def test_stable_registrations_are_counted(caplog):
    caplog.set_level(logging.INFO)
    name = "sincro_config.ServiceDiscoveryReporter"
    consul = MagicMock()
    with patch(f"{name}.Consul", return_value=consul):
        reporter = ServiceDiscoveryReporter("Worker", "localhost", 8500, "worker", 8000)
    consul.agent.service.register.side_effect = [None] * 4 + [
        ConnectionError(),
        None,
        None,
    ]
    with (
        patch(
            f"{name}.socket.gethostbyname",
            side_effect=["127.0.0.1"] * 6 + ["127.0.0.2"],
        ),
        patch("sincro_config.success_period.monotonic", side_effect=[0, 30, 300]),
        patch(f"{name}.time.sleep", side_effect=[None] * 6 + [KeyboardInterrupt]),
        patch(f"{name}.atexit.register"),
        pytest.raises(KeyboardInterrupt),
    ):
        reporter.run()
    rows = [r.msg for r in caplog.records]
    assert consul.agent.service.register.call_count == 7
    assert [r["outcome"] for r in rows] == [
        "success",
        "summary",
        "failed",
        "recovered",
        "success",
    ]
    assert [rows[i]["change"] for i in (0, 3, 4)] == [
        "initial",
        "unchanged",
        "address_changed",
    ]
    assert rows[1]["success_count"] == 3
    assert rows[1]["period_start"] <= rows[1]["period_end"]
