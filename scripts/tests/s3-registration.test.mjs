/** S3とConsulの応答を別々に変え、各周期の操作と結果を確認する。 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("S3の状態変化、登録拒否、解除失敗と復旧を記録する",()=>{
	const dir=mkdtempSync(join(tmpdir(),"s3-registration-"));
	try {
		const script=readFileSync("Docker/seaweedfs/consul-registrar.sh","utf8").replaceAll("/tmp/register.json",join(dir,"register.json"));
		const result=spawnSync("sh",["-c",`
cycle=1
sleep() { [ "$1" = 30 ] || exit 2; cycle=$((cycle+1)); if [ "$cycle" -gt 9 ]; then exit 0; fi; }
date() { echo $((cycle*150)); }
curl() {
    echo private-response >&2
    case "$*" in
        */status) echo probe >&3; [ "$cycle" -lt 7 ] || return 7 ;;
        */register*) echo register >&3; [ "$cycle" -ne 5 ] || return 22 ;;
        */deregister/*) echo deregister >&3; [ "$cycle" -ne 8 ] || return 22 ;;
    esac
}
exec 3>&2
${script}`],{encoding:"utf8",env:{...process.env,SERVICE_ADDRESS:"example",SERVICE_PORT:"1",PERIOD_SECONDS:"30"}});
		assert.equal(result.status,0);
		assert.deepEqual(result.stderr.trim().split("\n"),Array.from({length:9},(_,i)=>["probe",i<6?"register":"deregister"]).flat());
		const rows=result.stdout.trim().split("\n").map(JSON.parse);
		assert.deepEqual(rows.map(r=>[r.stage,r.outcome]),[
			["reachability","reachable"],["register","success"],["register","summary"],["register","failed"],["register","recovered"],
			["reachability","unreachable"],["deregister","success"],["deregister","failed"],["deregister","recovered"]]);
		assert.equal(rows[2].success_count,3);
		for (const row of [rows[3],rows[7]]) {assert.equal(row.level,"error");assert.equal(row.exit_code,22);}
		assert.ok(!result.stdout.includes("private-response"));
	} finally {rmSync(dir,{recursive:true,force:true});}
});
