# Dispatcher reasoning readiness

## Current integration status — 2026-10-17

The sections below this update retain the OpenRouter preparation evidence from
2026-10-14. They are historical observations, not a current environment inventory.
This document does not authorize inference, Agent activation, migrations or deployment.

The existing smoke CLI supports `--provider=openrouter` (the default) and
`--provider=gemini`. Gemini is fixed to `gemini-3.5-flash-lite` and
`https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`.
`GeminiSmokeConfigurationSchema` enforces `SYNTHETIC_ONLY` and
`PROVIDER_ONLY_SMOKE`. The adapter creates its three-option fixture internally and
compares the outgoing payload against that fixture before HTTP; it accepts no caller
business reasoning payload. Local schema, reference, ranking and TTL validation remain
mandatory. Free Tier is not treated as Zero Data Retention. OpenRouter retains its
separate model whitelist, provider pin and privacy filters.

Gemini configuration uses `GEMINI_SMOKE_ENDPOINT`, `GEMINI_SMOKE_MODEL`,
`GEMINI_SMOKE_MAX_TOKENS` (default 1024) and `GEMINI_SMOKE_TIMEOUT_MS` (default 20000).
Endpoint/model overrides must still match their fixed contract values. The live path
alone reads `GEMINI_API_KEY` supplied by the operator. Dry-run does not inspect key
presence or validity and reports credential readiness as unverified.

```powershell
node -r ts-node/register src/agent/smoke/agent-llm-smoke.ts --provider=gemini --dry-run
```

The separate live command requires explicit operator approval before invocation:

```powershell
node -r ts-node/register src/agent/smoke/agent-llm-smoke.ts --provider=gemini --live --approve-one-inference
```

Smoke performs at most one HTTP request without retries, starts no Agent and performs
no database admission. Activation flags must be unset/false. Gemini error diagnostics
inspect at most 4096 bytes of JSON and return fixed codes and HTTP status, never raw
provider messages, bodies or headers. Generic 404 responses remain
`PROVIDER_NOT_FOUND_UNCLASSIFIED`; model/access/request-specific classifications require
specific evidence. Reported cost remains null when the provider supplies no cost.

The operator reported a Gemini 3.5 Flash-Lite live smoke with HTTP 200/PASSED, including
schema, evidence and ranking validation. This is operator-supplied evidence; this
integration task performs no additional inference. The prior 95 mocked smoke tests
and isolated smoke-only Dispatcher suite (1638 passed, 6 skipped) do not establish
production Agent or business-data readiness.

The optional Agent reasoning runner is separate from Gemini smoke. It admits only
the existing OpenRouter model/provider pairs, consumes durable admission before HTTP
and can retry one transient failure within pacing/deadline limits. Host reasoning
requires `AGENT_RUNTIME_OPT_IN`, `AGENT_ENABLED`, `AGENT_LLM_ENABLED`,
`AGENT_LLM_LIVE_APPROVED` and `AGENT_VRP_SIMULATION_ENABLED` to be true, plus explicit
connection/provider settings. Defaults remain disabled. Gemini cannot enter that
runtime through the OpenRouter settings schema. PostgreSQL concurrency, broker flow,
business-service interoperability and production privacy eligibility remain separately
unverified. No execution endpoint or automatic dispatch approval is added.

## Historical OpenRouter preparation — 2026-10-14

Ngày audit: 2026-10-14. **Harness đã chuẩn bị; live inference chưa được phê duyệt và chưa gọi.** Chỉ đọc tài liệu công khai, audit source/environment presence, chạy dry-run và regression offline. Không gọi model/catalog/generation API thật, không bật Agent, không DB/Docker/migration/commit/push/deploy.

## Readiness và blockers

| Hạng mục | Kết luận |
|---|---|
| Synthetic input | Một case RETRY_EXHAUSTED, ba optionRefs, một evidenceRef, đủ 12 checks; không PII/UUID nghiệp vụ |
| JSON Schema | Xuất trực tiếp từ strict recommendation schema đang dùng; additionalProperties=false; backend refinements vẫn bắt buộc |
| Provider request | Dùng nguyên adapter: HTTPS, JSON Schema strict, no tools/no stream, token cap, timeout, no redirect |
| Policy | Giữ nguyên require_parameters=true, data_collection=deny, zdr=true, allow_fallbacks=false, provider pin và max_price=0 |
| Environment | AGENT_LLM_ENDPOINT, AGENT_LLM_MODEL, AGENT_LLM_API_KEY đều thiếu trong process và dispatcher `.env`; `.env.local` không tồn tại. Không in giá trị secret |
| Production activation flags | Chưa bật trong các nguồn đã audit; smoke từ chối nếu bất kỳ cờ activation nào true |
| Nemotron free | Blocker privacy: public page công bố session logging/use for product improvement. Chưa chứng minh phù hợp deny/ZDR; smoke chặn trước HTTP |
| Apodex free | Nằm trong whitelist hiện có, nhưng chưa xác minh json_schema và toàn bộ required parameters/privacy trên pinned novita/bf16 route. Không tuyên bố unsupported nếu chưa có bằng chứng route-level |
| Token usage | Adapter result hiện không expose usage. Smoke đọc usage qua bounded fetch instrumentation, không sửa adapter/budget metadata |
| Live account | API key validity, quota, route eligibility, model envelope, token usage và latency thực tế đều chưa xác minh |
| Budget admission | Source có worker/run/day locks, quota pool/global, fence/deadline, rate pacing và durable attempts. Smoke provider-only không gọi repository hay chứng minh PostgreSQL concurrency |

Nguồn công khai:

- [Nemotron free](https://openrouter.ai/nvidia/nemotron-3-super-120b-a12b:free) có JSON Schema support được quảng bá, nhưng cũng có disclosure về việc ghi nhận dữ liệu phiên. Model support không tự chứng minh privacy compatibility.
- [Structured Outputs](https://openrouter.ai/docs/guides/features/structured-outputs) yêu cầu chọn route hỗ trợ response_format/json_schema và require_parameters. Không tắt strict/required parameters khi thất bại.
- [Provider selection/ZDR](https://openrouter.ai/docs/guides/routing/provider-selection) mô tả ZDR như route filter. Nếu không có route phù hợp thì ghi nhận blocker, không bỏ filter.
- [Usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting) mô tả usage trực tiếp trên response; không cần gọi thêm generation API để đo trong smoke.

## Files mới

- [Smoke CLI](D:/KLTN/project/vector-backend/dispatcher-service/src/agent/smoke/agent-llm-smoke.ts).
- [Offline smoke tests](D:/KLTN/project/vector-backend/dispatcher-service/src/agent/smoke/agent-llm-smoke.spec.ts).
- Báo cáo readiness này.

Không sửa provider adapter, model whitelist, budget admission, privacy policy hoặc các test cũ. Các thay đổi chưa commit từ batch trước được giữ nguyên.

## Synthetic input và expected result

Harness tạo timestamp mới cho mỗi invocation, expiry sau 120 giây. Ba options:

| optionRef | Distance | Estimated duration |
|---|---:|---:|
| option_SMOKEFAST | 15 km | 25 phút |
| option_SMOKEBALANCED | 12 km | 30 phút |
| option_SMOKESHORT | 8 km | 35 phút |

**Đây là số liệu/checks tổng hợp để kiểm tra reasoning contract, không phải phương án VRP đã chạy thật hoặc evidence nghiệp vụ.** Không persist các options này. Payload không chứa đơn/tài xế/xe thật, contact, address, credentials hay raw backend evidence. `case_SMOKERETRYEXHAUSTED` và `evidence_SMOKECONSTRAINTS` chỉ là aliases tổng hợp.

Expected output giữ đúng chín trường: schemaVersion, caseRef, recommendedOptionRef, rankedOptionRefs, reasonCodes, explanation, evidenceRefs, requiresHumanApproval=true, executionAuthority=false.

- Ranking phải chứa đúng ba options, không trùng; recommended option phải đứng đầu hoặc null.
- Evidence/case refs phải thuộc input; unknown fields bị từ chối.
- TTL, qualitative explanation và comparative reasonCodes được validate bằng backend helper hiện có, không chỉ dựa vào provider JSON Schema.
- Không giả định model phải chọn một phương án cụ thể; lựa chọn và reasonCodes phải nhất quán với metrics.

## Lệnh chuẩn bị an toàn — không inference

Chạy trong PowerShell riêng:

```powershell
Set-Location 'D:\KLTN\project\vector-backend\dispatcher-service'
node -r ts-node/register src/agent/smoke/agent-llm-smoke.ts --dry-run
```

Không có arguments cũng là dry-run. Harness không tự load `.env`; chỉ đọc process environment được cung cấp. Output dry-run gồm synthetic input, expected JSON Schema, blockers, privacy requirements và presence booleans; không chứa API key hoặc Authorization header.

Kết quả đã chạy trong batch này: status=DRY_RUN, networkRequests=0, automaticRetries=0, productionAgentStarted=false. Blockers thực tế: endpoint/model/key thiếu và configuration invalid.

## Lệnh dành riêng cho sau khi có phê duyệt một lượt inference

**Chưa chạy các lệnh cấu hình/live bên dưới.** Không đặt API key trong command literal, shell history, file báo cáo hoặc chat. Dùng process environment trong một PowerShell riêng; các cờ AGENT_RUNTIME_OPT_IN, AGENT_ENABLED, AGENT_LLM_ENABLED và AGENT_LLM_LIVE_APPROVED phải unset/false, không bật production Agent để smoke.

Ví dụ staging cấu hình không secret, chỉ sau approval:

```powershell
$env:AGENT_LLM_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'
$env:AGENT_LLM_MODEL = 'apodex/apodex-1.1-mini:free'
$env:AGENT_LLM_MAX_TOKENS = '1024'
$env:AGENT_MODEL_TIMEOUT_MS = '20000'
```

API key có thể được người vận hành nhập bằng prompt được mask trong shell riêng:

```powershell
$smokeApiKey = Read-Host 'OpenRouter API key' -AsSecureString
$env:AGENT_LLM_API_KEY = [System.Net.NetworkCredential]::new('', $smokeApiKey).Password
```

Kiểm tra dry-run một lần nữa. Sau phê duyệt riêng cho đúng một request:

```powershell
node -r ts-node/register src/agent/smoke/agent-llm-smoke.ts --live --approve-one-inference
```

`--live` đơn lẻ bị chặn. Hai switches chỉ là guard kỹ thuật; chúng không thay thế phê duyệt của người dùng. Harness từ chối foreign endpoint, production activation flags, config không hợp lệ và Nemotron privacy blocker. Không auto chuyển model/provider, không retry và không nới policy. Nếu Apodex không hỗ trợ required parameters trên route đã pin, test phải FAILED với diagnostic tương ứng.

## Telemetry và tiêu chí kết luận

- Dùng đúng provider adapter và đúng request policy; instrumentation xác nhận policy/schema/input trước delegate fetch.
- Tối đa một attempted HTTP request/process invocation; không runner, budget repository, broker, AppModule, Order/Fleet/Payment hoặc dispatch API.
- Response clone được giới hạn 32 KiB, chỉ extract token counts/cost và diagnostic codes; không lưu/in response body, model explanation, headers hay server error messages.
- Usage phải là số nguyên không âm, total=prompt+completion; completion không vượt maxCompletionTokens. Thiếu/sai usage => TOKEN_USAGE_UNVERIFIED, không suy ra zero.
- `adapterLatencyMs`/`wallClockMs` là thời gian quan sát phía client, không phải provider-internal latency. Chưa có giá trị thực tế.
- `reportedCostCredits` chỉ lấy giá trị provider báo hoặc null. Không tuyên bố request chắc chắn không tiêu thụ quota hay chi phí; giữ free-model/zero-price policy của adapter.
- Diagnostic đã chuẩn bị cho auth/quota/rate-limit/provider unavailable, required parameters và privacy/pinned-route refusal. Không expose raw error chứa secret.
- PASSED chỉ khi adapter response, backend schema/scope/ranking/TTL và usage đều đạt. FAIL không kích hoạt phương án hay retry.

Compatibility cần kiểm chứng ở lượt live được phê duyệt: supported parameters của pinned endpoint, usage envelope, model-ID normalization, finish_reason=stop, token cap và deadline. Adapter hiện từ chối `tool_calls` khi field hiện diện kể cả null/empty; nếu provider trả shape đó, ghi nhận response incompatibility, không tự sửa policy/parser ở batch preparation.

## Kiểm thử đã thực hiện

- 16 smoke tests mới đều dùng fetch mock: default dry-run, config thiếu, separate approval, production flags, endpoint, NVIDIA policy guard, valid schema/scope/ranking/usage, hallucinated refs, usage sai/thiếu, token overrun, unsupported required parameters và timeout.
- Toàn bộ Dispatcher: **1.628 PASS, 6 skipped**, 60 suites PASS; 1.612 tests cũ giữ nguyên và PASS.
- Dispatcher Nest build/TypeScript và diff check: PASS.
- Không thay Admin/Routing/Gateway ở batch preparation nên không chạy lại các bộ không liên quan; kết quả batch LLM trước vẫn là Admin 90 và Gateway 4 PASS.
- **Inference/provider calls thực tế: 0.** Đang dừng trước request tiêu thụ quota để người dùng phê duyệt riêng sau khi giải quyết cấu hình và xác định model/policy phù hợp.
