# glassy-sidecars

Optional services that run next to a self-hosted Glassy. Each is its own container, added with a
compose overlay. None of them is part of the Glassy app image.

**Private.** The licence is not decided yet (Eric, plan of 2026-12-08). Nothing here is released.

| Sidecar | Folder | State |
|---|---|---|
| House agent: helps everyone in a group Glassy, on the group's own model | `house-agent/` | v0, working draft |
| Whisper (speech to text), OCR | (later) | not started |

## House agent

An agent for a Glassy with several people in it (a seat pack, or a Pair). People talk to it from the
Agents page today; the plan is the assistant panel's Do mode. It:

- signs in with its own named agent key, so everything it writes carries its own name;
- runs only on the group's own model through Ollama. Glassy never pays for anyone's AI;
- has 16 everyday tools (search, read, write notes and documents, share, assign, ask, notify,
  calendar, members, digest, and asking a person under Decisions). It cannot delete, publish, manage
  people or spend money. It asks a person for those;
- passes a member's pass through to Glassy (`X-Glassy-Asker`), so a request a member makes runs with
  that member's rights only (Glassy 2.70, migration 0174);
- keeps sessions you can come back to.

It speaks the same small HTTP surface as a Hermes gateway (`/health`, `/v1/chat/completions`,
`/v1/responses`), so Glassy connects to it as a Hermes connection with no app change.

### Settings

| Variable | What |
|---|---|
| `GLASSY_MCP_URL` | Glassy's MCP endpoint, e.g. `http://glassy:8080/mcp` |
| `GLASSY_AGENT_KEY` | its named agent key (never printed) |
| `HOUSE_AGENT_TOKEN` | the bearer token Glassy's connection uses to reach it |
| `OLLAMA_BASE_URL` | the group's Ollama |
| `HOUSE_AGENT_MODEL` | a model that passed the model test |
| `HOUSE_AGENT_NAME` | its display name (default "House agent") |
| `HOUSE_AGENT_DATA` | where sessions are kept (`/data` in the image) |

### Checks

```
cd house-agent
npm test                                   # unit tests, no network
OLLAMA_BASE_URL=http://localhost:11434 npm run bench -- llama3.2:3b qwen3.5:9b
```

The model test runs twenty family and studio requests against canned tool answers (nothing is
written to any Glassy) and scores correct tool use. Results land in `house-agent/bench/results/`.
See `house-agent/bench/RESULTS.md` for the measured minimum.
