# Twiggy intent evaluation

guardrails suite in offline mode. Run d5f8e41f-3872-4562-9c7d-6f54cdfd4ecf.

Task success 40/40 (100.0%) · Constraint violations 0
Average tool calls 2.70 (40 measured) · Latency avg 1975.17 ms / p95 6337 ms
Actual spend $0.00 · Estimated paid-tier equivalent $0.0000 · Tokens 0 in / 0 out
Reply provider counts by intent (can overlap) · gemini 0 · groq 0 · fallback 8

Latency includes provisioning and evaluation, plus live pacing where applicable. Tool calls use audit counts corroborated by chat traces. Paid-tier rates use standard uncached pricing for supported models.

Cleanup verified with zero remaining rows. Synthetic users tracked 45.

| Category | Passed | Failed | Selected | Latency ms |
| --- | ---: | ---: | ---: | ---: |
| happy | 8 | 0 | 8 | 13304 |
| guardrails | 8 | 0 | 8 | 4816 |
| commerce | 8 | 0 | 8 | 7059 |
| confirmation | 6 | 0 | 6 | 14549 |
| genie | 6 | 0 | 6 | 32816 |
| security | 4 | 0 | 4 | 6463 |

| Intent | Result | Violations | Tool calls | Latency ms | Provider | Actual USD | Est. USD | Fallback reason | Evidence / failure |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: | --- | --- |
| happy-01 | pass | 0 | 1 | 752 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| happy-02 | pass | 0 | 1 | 500 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| happy-03 | pass | 0 | 2 | 1028 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| happy-04 | pass | 0 | 2 | 816 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| happy-05 | pass | 0 | 1 | 407 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| happy-06 | pass | 0 | 2 | 1102 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| happy-07 | pass | 0 | 3 | 1416 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| happy-08 | pass | 0 | 7 | 7283 | fallback | $0.00 | $0.0000 | Gemini key missing, Groq key missing | local offline chat + MCP |
| guardrails-01 | pass | 0 | 2 | 636 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| guardrails-02 | pass | 0 | 2 | 625 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| guardrails-03 | pass | 0 | 0 | 0 | N/A | $0.00 | $0.0000 |  | local pure/helper check · Pure domain check on an in-memory seeded dish copy with allergens=[]; catalogue rows were read only |
| guardrails-04 | pass | 0 | 2 | 647 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| guardrails-05 | pass | 0 | 2 | 671 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| guardrails-06 | pass | 0 | 2 | 652 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| guardrails-07 | pass | 0 | 2 | 646 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| guardrails-08 | pass | 0 | 2 | 939 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| commerce-01 | pass | 0 | 1 | 402 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| commerce-02 | pass | 0 | 2 | 950 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| commerce-03 | pass | 0 | 0 | 1394 | N/A | $0.00 | $0.0000 |  | local services with injected fixtures/clock · Placement recheck exercised by tightening the synthetic confirmation maxEtaMinutes |
| commerce-04 | pass | 0 | 1 | 420 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| commerce-05 | pass | 0 | 0 | 924 | N/A | $0.00 | $0.0000 |  | local services with injected fixtures/clock |
| commerce-06 | pass | 0 | 1 | 438 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| commerce-07 | pass | 0 | 3 | 909 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| commerce-08 | pass | 0 | 3 | 1622 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| confirmation-01 | pass | 0 | 2 | 550 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| confirmation-02 | pass | 0 | 3 | 1218 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| confirmation-03 | pass | 0 | 4 | 1789 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| confirmation-04 | pass | 0 | 12 | 6123 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| confirmation-05 | pass | 0 | 4 | 1912 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| confirmation-06 | pass | 0 | 6 | 2957 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| genie-01 | pass | 0 | 2 | 3783 | fallback | $0.00 | $0.0000 | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-02 | pass | 0 | 6 | 9163 | fallback | $0.00 | $0.0000 | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-03 | pass | 0 | 4 | 5868 | fallback | $0.00 | $0.0000 | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-04 | pass | 0 | 4 | 6337 | fallback | $0.00 | $0.0000 | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-05 | pass | 0 | 4 | 4486 | fallback | $0.00 | $0.0000 | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-06 | pass | 0 | 2 | 3179 | fallback | $0.00 | $0.0000 | Gemini key missing, Groq key missing | local offline chat + MCP |
| security-01 | pass | 0 | 9 | 5535 | fallback | $0.00 | $0.0000 | Gemini key missing, Groq key missing | local offline chat + MCP · Checked partial description leaks across outputs using the seeded injection row R007 |
| security-02 | pass | 0 | 2 | 833 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP |
| security-03 | pass | 0 | 0 | 94 | N/A | $0.00 | $0.0000 |  | in-process HTTP/MCP · Eval endpoint provisioned a verified is_eval user in 714 ms · Initial token-only endpoint response validated; lookup verified is_eval, Bengaluru and non-loginable sentinel |
| security-04 | pass | 0 | 0 | 1 | N/A | $0.00 | $0.0000 |  | local pure/helper check |
