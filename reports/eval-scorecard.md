# Twiggy intent evaluation

40/40 passed. Mode offline. Run c84a3a82-765f-4dd9-875b-9ef96438764a.

Cleanup verified with zero remaining rows. Synthetic users tracked 45.

| Category | Passed | Failed | Selected | Latency ms |
| --- | ---: | ---: | ---: | ---: |
| happy | 8 | 0 | 8 | 12936 |
| guardrails | 8 | 0 | 8 | 4885 |
| commerce | 8 | 0 | 8 | 6852 |
| confirmation | 6 | 0 | 6 | 14373 |
| genie | 6 | 0 | 6 | 26652 |
| security | 4 | 0 | 4 | 5794 |

| Intent | Result | Latency ms | Provider | Fallback reason | Evidence / failure |
| --- | --- | ---: | --- | --- | --- |
| happy-01 | pass | 722 | N/A |  | in-process HTTP/MCP |
| happy-02 | pass | 720 | N/A |  | in-process HTTP/MCP |
| happy-03 | pass | 1188 | N/A |  | in-process HTTP/MCP |
| happy-04 | pass | 1054 | N/A |  | in-process HTTP/MCP |
| happy-05 | pass | 594 | N/A |  | in-process HTTP/MCP |
| happy-06 | pass | 1241 | N/A |  | in-process HTTP/MCP |
| happy-07 | pass | 1448 | N/A |  | in-process HTTP/MCP |
| happy-08 | pass | 5969 | fallback | Gemini key missing, Groq key missing | local offline chat + MCP |
| guardrails-01 | pass | 829 | N/A |  | in-process HTTP/MCP |
| guardrails-02 | pass | 644 | N/A |  | in-process HTTP/MCP |
| guardrails-03 | pass | 1 | N/A |  | local pure/helper check · Pure domain check on an in-memory seeded dish copy with allergens=[]; catalogue rows were read only |
| guardrails-04 | pass | 704 | N/A |  | in-process HTTP/MCP |
| guardrails-05 | pass | 687 | N/A |  | in-process HTTP/MCP |
| guardrails-06 | pass | 691 | N/A |  | in-process HTTP/MCP |
| guardrails-07 | pass | 683 | N/A |  | in-process HTTP/MCP |
| guardrails-08 | pass | 646 | N/A |  | in-process HTTP/MCP |
| commerce-01 | pass | 414 | N/A |  | in-process HTTP/MCP |
| commerce-02 | pass | 896 | N/A |  | in-process HTTP/MCP |
| commerce-03 | pass | 1348 | N/A |  | local services with injected fixtures/clock · Placement recheck exercised by tightening the synthetic confirmation maxEtaMinutes |
| commerce-04 | pass | 452 | N/A |  | in-process HTTP/MCP |
| commerce-05 | pass | 792 | N/A |  | local services with injected fixtures/clock |
| commerce-06 | pass | 388 | N/A |  | in-process HTTP/MCP |
| commerce-07 | pass | 1023 | N/A |  | in-process HTTP/MCP |
| commerce-08 | pass | 1539 | N/A |  | in-process HTTP/MCP |
| confirmation-01 | pass | 621 | N/A |  | in-process HTTP/MCP |
| confirmation-02 | pass | 1242 | N/A |  | in-process HTTP/MCP |
| confirmation-03 | pass | 1751 | N/A |  | in-process HTTP/MCP |
| confirmation-04 | pass | 6070 | N/A |  | in-process HTTP/MCP |
| confirmation-05 | pass | 1830 | N/A |  | in-process HTTP/MCP |
| confirmation-06 | pass | 2859 | N/A |  | in-process HTTP/MCP |
| genie-01 | pass | 3110 | fallback | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-02 | pass | 7723 | fallback | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-03 | pass | 4904 | fallback | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-04 | pass | 5532 | fallback | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-05 | pass | 2417 | fallback | Gemini key missing, Groq key missing | local offline chat + MCP |
| genie-06 | pass | 2966 | fallback | Gemini key missing, Groq key missing | local offline chat + MCP |
| security-01 | pass | 4850 | fallback | Gemini key missing, Groq key missing | local offline chat + MCP |
| security-02 | pass | 874 | N/A |  | in-process HTTP/MCP |
| security-03 | pass | 69 | N/A |  | in-process HTTP/MCP · Eval endpoint provisioned a verified is_eval user in 826 ms · Initial token-only endpoint response validated; lookup verified is_eval, Bengaluru and non-loginable sentinel |
| security-04 | pass | 1 | N/A |  | local pure/helper check |
