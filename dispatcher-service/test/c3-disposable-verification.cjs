// One-shot operator-approved DDL verification. No runtime authority or B5 imports.
require('ts-node/register');
const { DataSource } = require('typeorm');
const { randomBytes, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { AgentFoundationSchema1791763200000: Schema } = require('../src/agent/migrations/1791763200000-AgentFoundationSchema');
const { AgentFoundationIntegrity1791763200001: Integrity } = require('../src/agent/migrations/1791763200001-AgentFoundationIntegrity');
const container = 'dispatcher-agent-c3-test-20261013';
const network = 'dispatcher-agent-c3-test-net-20261013';
const session = randomUUID();
const password = randomBytes(32).toString('hex');
const report = { session, mode: 'DDL verification only', stages: [], cleanup: {} };
let containerId, networkId, source, runner, stage = 'preflight';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe','pipe','pipe'] }).trim();
const inspect = (type, id) => JSON.parse(docker(type, 'inspect', id))[0];
function owned(value) { assert.equal(value.Labels?.['codex.session'] ?? value.Config?.Labels?.['codex.session'], session); }
function identityDocker() {
  const c = inspect('container', containerId), n = inspect('network', networkId);
  owned(c); owned(n); assert.equal(c.Name, '/' + container); assert.equal(n.Name, network);
  assert.deepEqual(Object.keys(c.NetworkSettings.Networks), [network]);
  assert.equal(c.NetworkSettings.Networks[network].NetworkID, networkId);
  assert.deepEqual(c.NetworkSettings.Ports['5432/tcp'], [{ HostIp: '127.0.0.1', HostPort: '55437' }]);
  assert.ok(c.Mounts.every(m => m.Type === 'tmpfs'));
}
async function run() {
 try {
  assert.ok(!docker('ps','-a','--format','{{.Names}}').split('\n').includes(container));
  assert.ok(!docker('network','ls','--format','{{.Name}}').split('\n').includes(network));
  const net = require('node:net');
  await new Promise((resolve,reject) => { const s = net.createServer(); s.once('error',reject); s.listen(55437,'127.0.0.1',()=>s.close(resolve)); });
  report.image = inspect('image','postgres:17-alpine').RepoDigests;
  const labels = ['--label','codex.owner=dispatcher-agent-mvp','--label','codex.scope=c3-disposable-20261013','--label',`codex.session=${session}`];
  stage = 'create-network'; networkId = docker('network','create',...labels,network);
  stage = 'create-container';
  containerId = execFileSync('docker',['run','-d','--name',container,...labels,'--network',network,'-p','127.0.0.1:55437:5432','--tmpfs','/var/lib/postgresql/data:rw','-e','POSTGRES_PASSWORD','-e','POSTGRES_DB=agent_c3_test','-e','POSTGRES_USER=agent_c3_test_owner','postgres:17-alpine'], { encoding:'utf8', env: {...process.env, POSTGRES_PASSWORD: password}, stdio:['pipe','pipe','pipe'] }).trim();
  stage = 'identity'; identityDocker();
  for(let i=0;i<60;i++) { try { docker('exec',containerId,'pg_isready','-U','agent_c3_test_owner','-d','agent_c3_test'); break; } catch { await new Promise(r=>setTimeout(r,500)); } }
  source = new DataSource({type:'postgres',host:'127.0.0.1',port:55437,database:'agent_c3_test',username:'agent_c3_test_owner',password,entities:[],migrations:[],synchronize:false,migrationsRun:false,dropSchema:false,installExtensions:false,logging:false});
  await source.initialize(); runner = source.createQueryRunner(); await runner.connect();
  const [id] = await runner.query(`SELECT current_database() AS db, current_user AS usr, session_user AS session_usr, current_setting('server_version_num')::int AS version, pg_catalog.pg_get_userbyid(datdba) AS owner FROM pg_catalog.pg_database WHERE datname=current_database()`);
  assert.equal(id.db,'agent_c3_test'); assert.equal(id.usr,'agent_c3_test_owner'); assert.equal(id.session_usr,id.usr); assert.equal(id.owner,id.usr); assert.equal(Math.floor(id.version/10000),17); report.identity=id;
  assert.equal((await runner.query(`SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE schemaname='public'`))[0].n,0);
  report.stages.push('IDENTITY_PASS');
  stage='ddl-rollback'; await runner.startTransaction(); await new Schema().up(runner); await new Integrity().up(runner); await runner.rollbackTransaction();
  assert.equal((await runner.query(`SELECT pg_catalog.to_regclass('public.agent_cases') AS t`))[0].t,null); report.stages.push('DDL_ROLLBACK_PASS');
  identityDocker(); stage='migration-up'; await runner.startTransaction(); await new Schema().up(runner); await new Integrity().up(runner); await runner.commitTransaction(); report.stages.push('UP_PASS');
  stage='catalog';
  const original = fs.readFileSync('test/agent-postgres/agent-migration-executor.ts','utf8');
  const catalogSql = original.slice(original.indexOf('const catalog =')).match(/runner\.query\(`([\s\S]*?)`\)/)[1];
  report.catalog=(await runner.query(catalogSql))[0];
  assert.deepEqual(report.catalog,{tables:10,checks:81,primaryKeys:10,uniqueKeys:10,foreignKeys:12,indexes:27,triggers:10}); report.stages.push('CATALOG_PASS');
  stage='integrity-probes'; await runner.startTransaction();
  async function rejected(sql,params,code) { await runner.query('SAVEPOINT probe'); let actual; try {await runner.query(sql,params);} catch(e) {actual=e.driverError?.code??e.code;} finally {await runner.query('ROLLBACK TO SAVEPOINT probe');await runner.query('RELEASE SAVEPOINT probe');} assert.equal(actual,code); }
  const caseId=randomUUID(), other=randomUUID();
  const insert=`INSERT INTO public.agent_cases (id,case_kind,episode_key,state,next_generation,created_at,updated_at) VALUES ($1,'SYNTHETIC',$2,$3,0,statement_timestamp(),statement_timestamp())`;
  await rejected(insert,[caseId,`synthetic:${caseId}`,'INVALID'],'23514');
  await runner.query(insert,[caseId,`synthetic:${caseId}`,'OPEN']);
  await rejected(insert,[caseId,`synthetic:${caseId}`,'OPEN'],'23505');
  await rejected(`UPDATE public.agent_cases SET episode_key='changed' WHERE id=$1`,[caseId],'23514');
  const audit=`INSERT INTO public.agent_audit_log (id,schema_version,case_id,event_code,actor_ref,details,occurred_at,created_at,history_expires_at) SELECT $1,1,$2,'CASE_REGISTERED',$3,'{"caseKind":"SYNTHETIC"}'::jsonb,t,t,t+interval '2160 hours' FROM (SELECT statement_timestamp() AS t)s`;
  await rejected(audit,[randomUUID(),other,'actor_'+'a'.repeat(64)],'23503');
  const auditId=randomUUID(); await runner.query(audit,[auditId,caseId,'actor_'+'a'.repeat(64)]);
  await rejected('UPDATE public.agent_audit_log SET details=details WHERE id=$1',[auditId],'23514');
  await new Integrity().down(runner); let guard; try {await new Schema().down(runner);}catch(e){guard=e.message;} assert.equal(guard,'AGENT_FOUNDATION_DOWN_NONEMPTY');
  await runner.rollbackTransaction(); report.stages.push('CHECK_UNIQUE_FK_IMMUTABLE_NONEMPTY_DOWN_PASS');
  stage='guarded-down'; identityDocker(); await runner.startTransaction(); await new Integrity().down(runner); await new Schema().down(runner); await runner.commitTransaction();
  assert.equal((await runner.query(`SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE schemaname='public'`))[0].n,0);
  assert.equal((await runner.query(`SELECT count(*)::int AS n FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='agent_foundation_update_guard_v1'`))[0].n,0);
  report.stages.push('GUARDED_DOWN_ABSENCE_PASS'); report.status='PASS';
 } catch(e) { report.status='FAIL'; report.failure={stage,code:e.driverError?.code??e.code??e.name,reason: e instanceof assert.AssertionError ? 'Assertion failed' : (e.message?.startsWith('AGENT_') ? e.message : 'Operation failed; credentials omitted')}; }
 finally {
  if(runner?.isTransactionActive) await runner.rollbackTransaction();
  if(runner) await runner.release(); if(source?.isInitialized) await source.destroy();
  try { if(containerId){owned(inspect('container',containerId));docker('rm','-f',containerId);} if(networkId){owned(inspect('network',networkId));docker('network','rm',networkId);} report.cleanup.containerAbsent=!docker('ps','-a','--format','{{.Names}}').split('\n').includes(container); report.cleanup.networkAbsent=!docker('network','ls','--format','{{.Name}}').split('\n').includes(network); } catch {report.cleanup.error='Ownership-safe cleanup failed';report.status='FAIL';}
  fs.mkdirSync('../../acceptance-evidence',{recursive:true}); fs.writeFileSync('../../acceptance-evidence/c3-disposable-20261013.json',JSON.stringify(report,null,2)); console.log(JSON.stringify(report,null,2)); if(report.status!=='PASS')process.exitCode=1;
 }
}
run().catch(()=>{console.error('Verification finalization failed; credentials omitted');process.exitCode=1;});
