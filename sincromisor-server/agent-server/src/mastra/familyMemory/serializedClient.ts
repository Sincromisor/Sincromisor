/**
 * Mastra と家族記憶が共有する単一 SQLite 接続の排他境界。
 *
 * libSQL の接続プールは対話型トランザクションが唯一の接続を占有中、
 * 別の操作を待機させず失敗させる。そのため JS 側で全操作を直列化し、
 * トランザクションは commit / rollback / close まで排他を保持する。
 */
import {
	type Client,
	createClient,
	type InArgs,
	type InStatement,
	type Transaction,
	type TransactionMode,
} from "@libsql/client";

function createGate() {
	let tail = Promise.resolve();
	const acquire = async (): Promise<() => void> => {
		const previous = tail;
		let release!: () => void;
		tail = new Promise<void>((resolve) => {
			release = resolve;
		});
		await previous;
		return release;
	};
	const run = async <T>(operation: () => Promise<T>): Promise<T> => {
		const release = await acquire();
		try {
			return await operation();
		} finally {
			release();
		}
	};
	return { acquire, run };
}

/** 終了操作だけが共有接続の排他を解除する。失敗時も未完了のトランザクションを閉じる。 */
function wrapTransaction(tx: Transaction, release: () => void): Transaction {
	const close = () => {
		try {
			tx.close();
		} finally {
			release();
		}
	};
	return {
		get closed() {
			// SQLite が SQL エラーで暗黙ロールバックした場合もプールと排他を回収する。
			if (!tx.closed) return false;
			close();
			return true;
		},
		execute: (statement) => tx.execute(statement),
		batch: (statements) => tx.batch(statements),
		executeMultiple: (sql) => tx.executeMultiple(sql),
		async commit() {
			try {
				await tx.commit();
			} finally {
				close();
			}
		},
		async rollback() {
			try {
				await tx.rollback();
			} finally {
				close();
			}
		},
		close,
	};
}

/** Mastra の公開 Client 注入境界とリポジトリの双方へ渡す、共有可能な接続を生成する。 */
export function createSerializedSqliteClient(url: string): Client {
	const client = createClient({ url, concurrency: 1, timeout: 5000 });
	const gate = createGate();
	return {
		get closed() {
			return client.closed;
		},
		get protocol() {
			return client.protocol;
		},
		execute: (statement: InStatement, args?: InArgs) =>
			gate.run(() =>
				typeof statement === "string"
					? client.execute(statement, args)
					: client.execute(statement),
			),
		batch: (statements, mode) => gate.run(() => client.batch(statements, mode)),
		migrate: (statements) => gate.run(() => client.migrate(statements)),
		executeMultiple: (sql) => gate.run(() => client.executeMultiple(sql)),
		sync: () => gate.run(() => client.sync()),
		async transaction(mode?: TransactionMode) {
			const release = await gate.acquire();
			try {
				return wrapTransaction(await client.transaction(mode), release);
			} catch (error) {
				release();
				throw error;
			}
		},
		close: () => client.close(),
		reconnect: () => client.reconnect(),
	};
}
