# Benchmark: same buyer request, two interfaces (10 runs each)

Scripted runs, no LLM. Request: 3 products x 12 sites, 36-month terms, submitted for review.

| Interface | Completed | Agent actions (median) | Portal API requests (median) | Actions the audit log ties to an agent | Quote, $/month | Who approved the submission |
| --- | --- | --- | --- | --- | --- | --- |
| Agent clicking the UI | 10/10 | 30 | 11 | 0/8 | 22,126 | the agent itself |
| Agent calling WebMCP tools | 10/10 | 4 | 7 | 4/4 | 22,126 | the person (approval card) |

Reading it: the UI path is the best case for UI driving, since a script never misreads a screen.
A real LLM browser agent needs a model call per action on top of this. Wall-clock time is
left out on purpose: both scripted paths finish in about a second, so it says nothing here.
