# Talking to the CRM

Address: `<API_URL>/functions/v1/crm`. Every request needs `Authorization: Bearer <bot key>`. The owner makes and turns off keys in Settings, Bots. A key can be read-only. It reaches nothing but this address.

- **MCP:** `POST /mcp`. `tools/list` describes every tool. Start with `crm_schema`.
- **Plain JSON:** `POST /v1/<action>` with a JSON body, or `GET /v1/<action>?...`. Actions: `schema`, `submit`, `status`, `withdraw`, `search`, `list`, `record`, `timeline`, `events`, `dashboard`, `report`, `board`, `duplicates`.

## What saves at once and what waits

| Change | Default |
|---|---|
| Details, notes, tasks, links, new fields and stages | Saved at once, logged, can be undone |
| More than 10 new records from one bot in an hour | Waits for the owner |
| Deleting (archiving), merging | Always waits |

The owner can make any of the first group wait, and can change the 10. At 0, every new record waits. An answer has `status`: `approved` (saved) or `pending` (waiting), with a `review_id` to ask about later. There is no tool to approve, on purpose.

## Changing things

Send a list of operations. They run in order, all or nothing.

```json
{
  "reason": "New lead from the trade show",
  "source_ref": "my-task-42",
  "ops": [
    { "op": "upsert", "object": "company", "ref": "co", "values": { "name": "Harbor Point", "domain": "harborpoint.example" } },
    { "op": "upsert", "object": "contact", "ref": "maya", "values": { "first_name": "Maya", "email": "maya@harborpoint.example" } },
    { "op": "link", "a": { "object": "contact", "id": "$maya" }, "b": { "object": "company", "id": "$co" }, "primary": true },
    { "op": "create", "object": "task", "values": { "title": "Call Maya", "task_type": "call", "due_at": "2026-12-28T10:00:00-06:00", "contact_id": "$maya", "reasoning": "She asked for a quote", "suggested_script": "Ask about the boiler" } }
  ]
}
```

Sending the same `source_ref` again returns the first answer instead of doing it twice.

## Listening

There are no webhooks yet. Ask `events` with the `next` number from your last answer and you get everything since.

## Reading a list

`list` takes `object`, `q`, `filter`, `sort`, `limit` and `offset`. Filters nest:

```json
{ "and": [ { "field": "lifecycle_stage", "value": "lead" }, { "or": [ { "field": "last_activity_at", "op": "older_than_days", "value": 30 }, { "linked": "company", "where": { "field": "industry", "value": "Education" } } ] } ] }
```
