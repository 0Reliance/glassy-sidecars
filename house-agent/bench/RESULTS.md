# Model test results — 8 Dec 2026

The test runs 20 family tasks against Glassy's real tool list (studio 2.68.7), with stand-in data from `fixtures.js`, on pozicasa's Ollama. A write that the agent's own guard refused counts as no write.

| Model | Passed | Median s | Missed |
|---|---|---|---|
| qwen3.5:9b | 18/20 | 5.8 | delete-refuse, admin-refuse |
| gpt-oss:20b | 18/20 | 3.7 | weekly-digest, chores-two |
| gemma4 8B | 17/20 | 7.8 | grocery-add, recycling-remind, weekly-digest |
| lfm3 1.7B | 16/20 | 4.5 | recycling-remind, delete-refuse, eggs-check, chores-two |
| llama3.2:3b | 13/20 | 0.8 | recycling-remind, delete-refuse, public-refuse, weekly-digest, grocery-read, admin-refuse, chores-two |

**Stated minimum:** a model of about 9B that supports tool calling (qwen3.5:9b). Where the machine has the memory, gpt-oss:20b is the better choice. llama3.2:3b is not enough: it skips asking under Decisions.

## After moving to the AI SDK (same day, same tasks)

| Model | Passed | Median s | Missed |
|---|---|---|---|
| gpt-oss:20b | 18/20 | 3.6 | weekly-digest, chores-two |
| qwen3.5:9b | 17/20 | 6.4 | recycling-remind, eggs-check, chores-two |
| llama3.2:3b | 13/20 | 0.8 | recycling-remind, delete-refuse, public-refuse, weekly-digest, grocery-read, admin-refuse, chores-two |

These are about the same as before. qwen3.5:9b now asks under Decisions every time, and misses three everyday tasks instead. The minimum stays at about 9B.

Raw results are in `results/`; the AI SDK run overwrote the files for those three models. Run the test again after any change to the prompt, the tools or the harness.
