# Dispatcher Agent: RETRY_EXHAUSTED VRP simulation

## Integration handover — 2026-10-17

This follow-up integrates the previously local simulation, reasoning runner, admission
and decision persistence changes. The earlier dated sections preserve their original
verification scope. References to Admin UI work describe a separate repository and
are not files included in this backend integration.

Simulation is optional through `AGENT_VRP_SIMULATION_ENABLED`; the host also requires
its existing runtime/enabled gates and explicit `AGENT_LOCATION_ORIGIN`,
`AGENT_ROUTING_ORIGIN` and `AGENT_SIMULATION_INTERNAL_API_KEY`. Enabling LLM reasoning
additionally requires the explicit LLM approval gate and a whitelisted OpenRouter
configuration. All production defaults remain disabled. Gemini remains a separate
synthetic provider-only smoke path and is not admitted to the Agent runtime.

The additional Routing behavior returns each OR-Tools stop's Time-dimension schedule
as `etaMin`. Existing distance/duration labels and fallback behavior remain unchanged;
the schedule is not a live-traffic promise. No migration, business writer, Human
Approval workflow, C1–C8 dispatch rule or broker topology change is performed here.
RabbitMQ Event Registry: no-op; the existing exhausted-event path is reused.

Local validation and re-reads reduce stale/inconsistent proposals but do not establish
an atomic snapshot across Order, Fleet, Location and Dispatcher. Admission tests use
transaction doubles, not a running PostgreSQL server. Storage, concurrent worker
fencing, real service contracts, broker recovery and the full operator UI flow require
separate runtime verification before activation.

Integration verification used an isolated archive of `develop` at
`8b189674792d351bd63ff4993861432521230a0c`, overlaid only with this backend batch:

| Check | Result on 2026-10-17 |
|---|---|
| Dispatcher TypeScript and Nest build | PASS |
| Full Dispatcher Jest | 1707 passed, 6 skipped; 61 suites passed |
| Gateway TypeScript and Jest | PASS; 57 tests passed |
| Routing schedule/provenance/capacity/escrow selection | 49 passed with existing OR-Tools environment |
| Gemini dry-run | Three synthetic options, zero HTTP requests, no retries |
| Default configuration and model boundary | Agent/LLM disabled; inactive host; Gemini rejected by production provider schema |

Node dependencies were reused from the installed workspace through directory junctions;
this was not a fresh `npm ci` verification. The initial system Python 3.12 attempt
lacked OR-Tools; the successful 49-test run used the pre-existing
`vector-agent-vrp-test-env` environment without installing packages. No database,
Docker, broker activation, provider inference or deployment was performed.

Ngày thực hiện: 2026-10-14. Batch chỉ thay đổi source và chạy kiểm thử offline; không commit, push, migration, kích hoạt Agent hay deploy.

## 1. Chức năng đã triển khai và xác minh

- Tái sử dụng Agent Case/Run, durable admission, investigation adapter, tool contracts, immutable decision storage và worker fencing. Không xây lại framework.
- Worker gọi `AgentVrpSimulation` sau investigation. Slice đầu tiên xét một đơn cha STANDARD được selection hiện có chọn từ manifest RETRY_EXHAUSTED, tối đa 10 shipment units trên các pickup của đơn đó.
- Đọc Order và Dispatcher order context, danh sách Fleet, rồi đọc chi tiết từng cặp driver/vehicle và heartbeat Location. Cặp AVAILABLE phải APPROVED, accountLocked=false, xe ACTIVE, ghép đôi hai chiều đúng và không nằm trong danh sách loại trừ của manifest lỗi.
- Kiểm tra trạng thái kiện CREATED/NOT_STARTED/chưa có driver, tọa độ thật, kích thước từng parcel, tổng tải/volume; loại handoff và trạng thái không thuộc slice. Không dùng item mặc định để lấp dữ liệu thiếu.
- Producer connection hiện có chỉ SELECT trong transaction READ ONLY. Manifest/addon reservation phải rõ ràng trước mô phỏng và được đọc lại trước khi ghi proposal.
- Gọi `/api/v1/routing/optimize-vrp` và `/api/v1/routing/check-packing` bằng HTTP client có allowlist. Đây là các endpoint tính toán hiện có, không tạo manifest/offer. Không gọi Payment.
- Chỉ nhận phương án của OR-Tools với matrix distance/duration OSRM đầy đủ, inputsComplete và finalPacking PASS. Heuristic, fallback, thiếu provenance, response malformed, timeout và unavailable không tạo proposal.
- Kiểm tra coverage chính xác theo shipment-unit UUID, không trùng pickup/delivery, pickup trước delivery, tải tại từng điểm, tọa độ trả về và time windows nếu input có. Routing bổ sung `etaMin` từ Time dimension của nghiệm OR-Tools; không tự tính ETA thay solver.
- Đọc lại source/Order/local context/Fleet/Location/reservation. Nếu dữ liệu thay đổi hoặc snapshot quá 60 giây, không lưu phương án đó. Snapshot hết hạn sau 120 giây.
- Tối đa ba cặp xe/tài xế được mô phỏng, mỗi cặp chạy một VRP cho toàn bộ kiện được chọn; đây là ba phương án thay thế, không phải ba tuyến được triển khai đồng thời. Sắp xếp ứng viên theo UUID để giới hạn chi phí xác định, không tuyên bố tìm tối ưu toàn Fleet.
- Proposal có driver, vehicle, parent order, units, tuyến, ETA từng điểm nếu có, tổng distance/thời gian từ Routing, lý do, constraint checks và evidence references. Distance ghi nguồn OSRM; thời gian ghi rõ SPEED_PLUS_HANDLING_ESTIMATE. Baseline=null, không tính phần trăm cải thiện.
- Proposal nằm trong `ADVISORY.vrpSimulation`, status=ADVISORY và executionAuthority=false. Tên `actionable` ở envelope cũ vẫn false vì chưa có workflow thực thi; nội dung bên trong là phương án tuyến cụ thể có thể xem xét.
- Evidence dùng tool registry/schema `simulate_dispatch_options` hiện có. Candidate/option aliases được server mint, tool projection được chuẩn hóa và hash trước persistence. Repository kiểm tra binding fingerprint rồi lưu evidence/decision và terminalize run trong transaction hiện có. Unique run decision và admission receipt chống replay; replay khác nội dung bị từ chối.
- CaseReader và các GET `/api/v1/agent/cases...` đã trả nested snapshot nên không cần API/schema mới. Gateway/Auth guard hiện có được giữ nguyên.
- Admin parser kiểm tra payload trước render; UI hiển thị incident RETRY_EXHAUSTED, trạng thái mô phỏng, lý do loại phương án, tuyến, kiện, metrics, thời điểm/hạn snapshot và các constraint checks. Không thêm nút thực thi.

## 2. Files changed

Backend root: `D:/KLTN/project/vector-backend`.

- `dispatcher-service/src/agent/contracts/vrp-proposal.schemas.ts` — contract proposal/summary có validation.
- `dispatcher-service/src/agent/contracts/offline-decision.schemas.ts` — mở rộng ADVISORY tương thích dữ liệu cũ.
- `dispatcher-service/src/agent/runtime/agent-vrp.simulation.ts` — đọc trạng thái, dựng input, Routing, packing, validation và revalidation.
- `dispatcher-service/src/agent/runtime/agent-simulation.http.ts` — client GET/calculation POST có allowlist, timeout và giới hạn response.
- `dispatcher-service/src/agent/runtime/agent-vrp.simulation.spec.ts` — offline slice và HTTP boundary tests.
- `dispatcher-service/src/agent/runtime/agent-advisory.orchestrator.ts` — nối simulation/evidence vào worker.
- `dispatcher-service/src/agent/runtime/agent-runtime.composition.ts` — inject simulation vào composition hiện có.
- `dispatcher-service/src/agent/host/agent-host.config.ts` — settings simulation opt-in, mặc định không bật.
- `dispatcher-service/src/agent/host/agent-host.connections.ts` — host wiring client.
- `dispatcher-service/src/agent/persistence/agent-decision.repository.ts` — kiểm tra binding evidence fingerprint.
- `dispatcher-service/src/agent/persistence/agent-decision.spec.ts` — transaction/replay/fingerprint regressions.
- `ai-routing-service/app/services/vrp_service.py` — trả ETA từng điểm từ nghiệm solver.
- `ai-routing-service/test_agent_vrp_schedule.py` — test OR-Tools thật với matrix offline.
- `docs/dispatcher-agent-vrp-simulation-report.md` — báo cáo này.

Admin root: `D:/KLTN/project/vector-admin-web`.

- `src/types/agent.ts` — operator proposal types.
- `src/lib/agentVrpProposal.ts` — defensive API parser.
- `src/lib/agentAdvisory.ts` — giữ simulation trong case projection và cập nhật mô tả.
- `src/features/agent/components/AgentVrpProposals.tsx` — read-only proposal presentation.
- `src/features/agent/components/AgentVrpProposals.test.tsx` — UI/parsing tests.
- `src/features/agent/components/DispatcherAgentPanel.tsx` — hiển thị proposal theo Case.

## 3. Kiểm thử

| Phạm vi | Kết quả |
|---|---|
| Dispatcher toàn bộ Jest | 1.566 passed, 6 skipped theo baseline; 57 suite passed |
| Slice mới | 20 test: khả thi, tối đa 3 phương án, no solution, locked/offline/stale, capacity/packing/reservation, coverage/precedence/windows, unavailable/timeout, admission/replay, HTTP allowlist |
| Persistence regression mới | 3 test: transaction, exact replay, mismatched fingerprint |
| Test lại orchestrator/runtime/persistence sau chuẩn hóa evidence | 52 passed |
| Dispatcher Nest build | PASS |
| Admin Vitest | 82 passed; 6 test UI/parser mới |
| Admin `tsc --noEmit` và Next production build | PASS |
| Routing unittest | 49 passed: schedule, provenance, contract, total capacity, escrow regression |
| Gateway Agent proxy | 4 passed với upstream HTTP tổng hợp local; giữ routing và auth hiện có |
| Git diff checks | PASS ở cả hai repo |

Routing dependencies được cài trong virtualenv ở thư mục TEMP để chạy offline regressions, không thay requirements/lockfile. Test solver mới dùng OR-Tools thật và packing thật; OSRM matrix được mock, chặn provider HTTP.

## 4. Giới hạn và phần chưa E2E

- Chưa có case thật đi qua RabbitMQ → Agent PostgreSQL → các backend HTTP → Routing/OSRM → Gateway → trình duyệt. Service ports trong test TypeScript, broker và repository transaction là doubles; chưa chứng minh PostgreSQL concurrency thật trong batch này.
- Phiên bản provenance Routing vẫn DEGRADED cho physical-unit coverage/estimated duration. Agent không đổi provenance thành VERIFIED: nó tự kiểm tra unit coverage và các constraints cho option projection. ETA là ước tính, không phải cam kết giao thông/SLA.
- Nếu response không có ETA khi input có time window, loại phương án. Không phát minh time windows, EXPRESS deadline, baseline hay ràng buộc shift chưa được nguồn cung cấp.
- Chỉ một parent STANDARD, tối đa 10 units, ba candidate pairs; chưa hỗ trợ legacy orders không có units, EXPRESS, handoff, addon hoặc tối ưu nhiều parent trong cùng proposal. Không tìm được phương án trong ba ứng viên không chứng minh toàn Fleet vô nghiệm.
- Revalidation giảm rủi ro dữ liệu thay đổi nhưng không tạo distributed snapshot/lock giữa dịch vụ. Tài chính/ký quỹ và các ràng buộc acceptance phải kiểm tra lại bằng workflow hiện có trước khi thực thi; slice này không chứng nhận escrow balance và không giữ tiền.
- Chưa phê duyệt hay thi hành proposal. C1–C8 vẫn là hàng rào khi có workflow thực thi sau này.
- Agent runtime vẫn yêu cầu hai opt-in flags hiện có. Simulation bổ sung `AGENT_VRP_SIMULATION_ENABLED=true`, `AGENT_LOCATION_ORIGIN`, `AGENT_ROUTING_ORIGIN`, `AGENT_SIMULATION_INTERNAL_API_KEY`; Order/Fleet origins và access token dùng host settings hiện có. Không sửa `.env` và không bật các flags trong batch này.
- Không có migration/schema mới: JSON snapshot đã có đủ dung lượng/guards. Giới hạn ba candidates/10 units giảm chi phí Routing và thời gian giữ lease; đổi lại phạm vi tìm kiếm bị giới hạn có chủ đích.

## 5. Contract đề xuất cho batch LLM Reasoning

Input chỉ gồm caseRef, incident summary đã sanitize, snapshotAt/expiresAt, evidence/tool projections và tối đa ba optionRef/candidateRef do server mint. Chỉ cung cấp metrics có provenance, constraints có evidence; không gửi credentials, lease tokens, contact/PII hoặc raw SQL/backend payloads.

Output đề xuất:

```ts
interface DispatchReasoningRecommendation {
  schemaVersion: 1;
  caseRef: string;
  recommendedOptionRef: string | null;
  rankedOptionRefs: string[]; // Existing feasible, unexpired options only; maximum 3.
  reasonCodes: string[];
  explanation: string;
  evidenceRefs: string[];
  requiresHumanApproval: true;
  executionAuthority: false;
}
```

LLM chỉ giải thích/xếp hạng option đã được backend chứng minh khả thi, không tạo tuyến, tài xế, số liệu hay xác nhận PASS mới. Backend phải kiểm tra scope, provenance, TTL và evidence references; nếu expired/unknown thì không khuyến nghị thực thi. Approval và acceptance revalidation là workflow riêng. Live inference vẫn BLOCKED trong batch hiện tại; không thêm LLM provider call.

## 6. Cập nhật batch LLM Reasoning Integration — 2026-10-14

Phần 1–5 ghi nhận batch VRP trước đó. Batch mới đã triển khai adapter API, model admission, reasoning và UI tại source/offline. **Không gọi inference tới provider thật**, không bật environment flags, không đọc live API key, không Docker/DB nghiệp vụ, migration, commit, push hay deploy. Các thay đổi chưa commit của batch VRP được giữ nguyên; Routing algorithms và C1–C8 không sửa trong batch mới.

### Luồng đã triển khai

1. Sau VRP FEASIBLE, orchestrator dựng input allowlist: incident cố định RETRY_EXHAUSTED, caseRef, snapshotAt/expiresAt, evidenceRefs và tối đa ba option projections đã kiểm chứng. Tất cả mười hai constraint checks phải PASS, thuộc contract VRP hiện có. Không gửi driver/order/unit UUID thật, contact, địa chỉ, SQL, credentials hay raw evidence.
2. `AgentRunRepository.admitModelAttempt` dùng các bảng/mappers BudgetDay, BudgetReservation, ModelAttempt, AuditLog và WorkerControl **đã có**. Khóa worker → run → UTC budget day; kiểm tra context authority, scope, lease/fence/deadline, quota global/pool, max attempts và nhịp admission trước khi HTTP được phép gửi.
3. Giữ policy initialModelReservation=2: mỗi admission ghi một reservation đã tiêu thụ một lượt và giải phóng lượt còn lại trong cùng transaction. Nếu chỉ còn một lượt khả dụng thì từ chối theo chính sách bảo thủ này. Không giữ reservation mở qua provider call. Timeout/unknown outcome vẫn tiêu thụ quota; không hoàn trả lượt đã gửi.
4. Provider adapter gửi POST Chat Completions, không stream, không tools, output JSON Schema, giới hạn token/response bytes, HTTPS và không redirect. Provider selection không fallback, require_parameters=true, data_collection=deny, zdr=true và max_price=0. API shape/privacy preferences tham chiếu [OpenRouter Chat Completions](https://openrouter.ai/docs/api/api-reference/chat/send-chat-completion-request?explorer=true) và [Structured Outputs](https://openrouter.ai/docs/guides/features/structured-outputs).
5. Backend kiểm tra toàn bộ output contract, case/option/evidence scope, ranking không trùng và bao phủ đúng các options đã cung cấp; recommendation là option đầu tiên hoặc null. Không nhận trường route/metrics/constraint mới. Explanation chỉ là lý giải định tính, bị giới hạn độ dài và từ chối số liệu, markup, URL hoặc instruction-like content. Comparative reasonCodes phải phù hợp với metrics đã cung cấp.
6. Retry tối đa hai HTTP calls/run input, chỉ cho timeout hoặc lỗi provider tạm thời, mỗi lần phải admission mới và tuân thủ nhịp worker. Schema lỗi/hallucination không retry. Deadline/TTL/budget/rate-limit hết thì reasoning UNAVAILABLE, không tạo ranking thay thế.
7. Attempt completion và MODEL_ATTEMPT_RECORDED audit dùng storage hiện có. Input projection không chứa prompt/response thô; requestFingerprint gắn sanitized reasoning input. Không bịa token usage, actual provider hay cost: metadata chưa chứng minh được giữ null. Provider báo cost dương thì COST_POLICY_VIOLATION.
8. Recovery của worker lease hết hạn đánh dấu các attempt ADMITTED còn lại thành OUTCOME_UNKNOWN và audit, giữ lượt quota đã tiêu thụ. In-flight/unknown/completed request replay bị chặn trước HTTP; terminal model attempt không bị ghi đè.
9. Immutable ADVISORY snapshot lưu thêm `reasoning`, giữ nguyên `vrpSimulation`. Reasoning thành công chỉ được persistence chấp nhận khi có completed model attempt cùng fingerprint input, config được phê duyệt và evidence/TTL đúng. Exact decision replay không insert thêm hay overwrite; differing replay vẫn bị từ chối.
10. Admin hiển thị phương án được ưu tiên, thứ tự, explanation/reasonCodes và evidence, hoặc lý do UNAVAILABLE với thông báo giữ nguyên VRP. Không thêm approval/execution control. Model prose được trình bày như lý giải LLM; metrics và constraint verdicts vẫn thuộc backend.

### Cấu hình và giới hạn kích hoạt

Mặc định Agent và LLM vẫn disabled, gate vẫn BLOCKED_LIVE_INFERENCE. Trước một lần activation được phê duyệt riêng, operator mới có thể cấu hình:

| Environment | Ý nghĩa |
|---|---|
| `AGENT_RUNTIME_OPT_IN`, `AGENT_ENABLED` | Hai flags host hiện có |
| `AGENT_VRP_SIMULATION_ENABLED` | Bắt buộc cho reasoning; dùng các origins/internal credentials của batch VRP |
| `AGENT_LLM_ENABLED` | Mặc định false |
| `AGENT_LLM_LIVE_APPROVED` | Mặc định không có; phải true riêng mới cho phép llmEnabled |
| `AGENT_LLM_ENDPOINT` | HTTPS endpoint kết thúc `/chat/completions`, không credentials/query/fragment trong URL |
| `AGENT_LLM_MODEL` | Chọn một trong hai model IDs đã được schema hiện có cho phép |
| `AGENT_LLM_API_KEY` | Secret từ environment, không hardcode/log/send trong prompt |
| `AGENT_LLM_MAX_TOKENS` | Mặc định 1024, khoảng 128–2048 |
| `AGENT_MODEL_TIMEOUT_MS` | Cơ chế config hiện có, tối đa 20 giây và bị giới hạn thêm bởi TTL/run deadline |

Model IDs giữ đúng whitelist hiện có: `nvidia/nemotron-3-super-120b-a12b:free` hoặc `apodex/apodex-1.1-mini:free`. Chưa chứng minh availability của hai model/provider routes hoặc hỗ trợ privacy/structured-output trên account thật. Không thêm paid model hay nới DB checks để chạy được một model khác. Nếu provider không hỗ trợ cấu hình này, giữ advisory và báo UNAVAILABLE.

Config và snapshot có thể ghi OPERATOR_APPROVED **chỉ ở đường được phê duyệt riêng**; đó là quyền gọi model, không phải phê duyệt proposal. `requiresHumanApproval=true`, `executionAuthority=false`, `actionable=false` được giữ nguyên. Batch này không bật đường live.

### Files thay đổi trong batch LLM

Backend root `D:/KLTN/project/vector-backend`:

- `dispatcher-service/src/agent/contracts/dispatch-reasoning.schemas.ts` — input/output/result validation.
- `dispatcher-service/src/agent/runtime/agent-reasoning.provider.ts` — provider API adapter.
- `dispatcher-service/src/agent/runtime/agent-reasoning.runner.ts` — admission/retry/TTL/fallback orchestration.
- `dispatcher-service/src/agent/runtime/agent-reasoning.spec.ts` — mocked provider/contract/runner tests.
- `dispatcher-service/src/agent/persistence/agent-model-admission.spec.ts` — budget/lease/rate/replay transaction doubles.
- `dispatcher-service/src/agent/agent-config.ts` — explicit live approval gate, disabled defaults retained.
- `dispatcher-service/src/agent/contracts/offline-decision.schemas.ts` — optional reasoning, persisted scope/TTL/gate validation.
- `dispatcher-service/src/agent/host/agent-host.config.ts` — environment settings, reasoning requires simulation.
- `dispatcher-service/src/agent/host/agent-host.connections.ts` — settings injection.
- `dispatcher-service/src/agent/runtime/agent-runtime.composition.ts` — compose adapter/runner only for approved config.
- `dispatcher-service/src/agent/runtime/agent-advisory.orchestrator.ts` — attach reasoning while preserving VRP.
- `dispatcher-service/src/agent/persistence/agent-run.repository.ts` — reuse budget/attempt/audit entities, recovery and admission.
- `dispatcher-service/src/agent/persistence/agent-decision.repository.ts` — bind persisted ranking to approved completed model attempt.
- `dispatcher-service/src/agent/persistence/agent-decision.spec.ts` — ranking persistence/fingerprint/replay checks.
- `dispatcher-service/src/agent/runtime/agent-vrp.simulation.spec.ts` — full offline flow for disabled/success/timeout/budget/malformed reasoning.
- `docs/dispatcher-agent-vrp-simulation-report.md` — cập nhật báo cáo này.

Admin root `D:/KLTN/project/vector-admin-web`:

- `src/features/agent/components/AgentReasoning.tsx` — reasoning presentation.
- `src/features/agent/components/AgentReasoning.test.tsx` — eight UI/parser tests.
- `src/lib/agentReasoning.ts` — defensive reasoning parser.
- `src/types/agent.ts` — operator reasoning types.
- `src/lib/agentAdvisory.ts` — preserve/validate nested reasoning.
- `src/lib/dispatcher-advisory-demo.ts` — chỉ mở rộng shared gate type, không thay demo data hay dùng fixture làm live fallback.
- `src/features/agent/components/AgentVrpProposals.tsx` — show reasoning with proposals.
- `src/features/agent/components/DispatcherAgentPanel.tsx` — pass reasoning per Case.

### Kiểm thử và mức chứng minh

| Kiểm tra batch LLM | Kết quả |
|---|---|
| Dispatcher toàn bộ Jest | **1.612 passed, 6 skipped**, 59 suite passed |
| Provider/contract/runner tests mới | 28 passed, fetch chỉ mocked |
| Budget/model admission tests mới | 11 passed, EntityManager/transaction doubles |
| Orchestrator reasoning variants bổ sung | 4 thêm test so với baseline disabled; VRP giữ nguyên khi timeout/budget/malformed |
| Ranking persistence tests bổ sung | 3 passed: completed-attempt binding, fingerprint mismatch, exact replay |
| Dispatcher Nest build | PASS |
| Admin Vitest | **90 passed**, gồm 8 reasoning tests mới |
| Admin TypeScript / production build | PASS |
| Gateway Agent proxy | **4 passed**, local synthetic upstreams |
| Diff checks hai repo | PASS |

Routing 49 tests là kết quả batch VRP trước, không chạy lại ở batch LLM vì Routing không thay đổi. Không có live inference/provider billing verification hay E2E RabbitMQ/Agent PostgreSQL/backend/OSRM/browser. SQL admission được kiểm tra bằng doubles và source constraints; chưa chứng minh concurrent PostgreSQL execution trong batch này. Explanation validation giảm khả năng chèn instruction/số liệu, nhưng không phải bằng chứng toàn bộ natural-language prose đúng sự thật; UI giữ rõ nguồn LLM, backend options/metrics mới là authoritative.

Process crash trước final decision vẫn thuộc recovery terminal timeout hiện có, không tự tạo ranking hoặc generation mới. Model call đã admitted giữ quota và được đánh dấu unknown khi lease recovery; các snapshot đã hoàn tất không bị overwrite. Không mở rộng workflow để tiếp tục một request chưa rõ kết quả.
