# Functional specification

Given by the owner on 2026-12-26, drawn from HubSpot tutorials with Gemini. Kept as it was written.
What we decided differently, and why, is in [PLAN.md](PLAN.md).

## 1. Architecture & AI-First Mandate
Build an **AI-first, API-first CRM** designed to be dynamically configured and operated by an external **bot coordination platform** via API, while providing a fast, clean web UI for daily human use.

Every capability below must be exposed through clean, documented API endpoints (REST/JSON or MCP-compatible) and outbound webhooks so AI agents can:
1. Dynamically create, rename, and modify custom fields/properties on any core object (Contacts, Companies, Deals, Tasks) from natural-language instructions.
2. Programmatically import/upsert Contacts and Companies and auto-link associations.
3. Dynamically create and modify Deal Pipelines, Stages, Segments, and Workflows.
4. Create, update, prioritize, and assign **Tasks** to me (e.g., "Call [Contact]", "Follow up on [Deal]") linked directly to CRM records, with full audit logging and event sync back to the bot coordinator.

## 2. Core Data Model & Dynamic Schema Engine
All core objects must support both **standard fields** and **API-created custom properties** (text, number, currency, date, enum/dropdown, boolean):

* **Contacts**
  * Standard fields: `email` (unique key), `first_name`, `last_name`, `phone`, `job_title`, `owner_id` (nullable for unassigned leads), `lifecycle_stage` (e.g., Subscriber, Lead, Opportunity, Customer), `lead_status`, `created_at`, `updated_at`.
* **Companies**
  * Standard fields: `name`, `domain` (unique key), `owner_id`, plus dynamic custom fields.
* **Deals**
  * Standard fields: `name`, `amount`, `pipeline_id`, `stage_id`, `close_date`, `deal_type` (e.g., New Business, Renewal), `owner_id`, `status` (Open, Closed Won, Closed Lost).
* **Tasks (Human & AI-Assigned Action Layer)**
  * Standard fields: `title`, `description`, `task_type` (Call, Email, Meeting, To-Do), `due_at`, `priority`, `status` (Pending, Completed, Snoozed), `assigned_to`, `created_by` (Human or Bot Agent ID), and polymorphic links to `contact_id`, `company_id`, and/or `deal_id`.
  * Bot metadata fields: `source_agent`, `reasoning`, `suggested_script` (displayed in the UI so I know why a bot queued the task and what talking points to use).
* **Activities / Timeline Events**
  * Immutable chronological log per record capturing: record creation, property/stage changes, manual or AI-generated Notes, logged 1:1 Emails, Marketing Broadcasts, Meetings, Calls, and Task completions.
* **Bi-Directional Associations**
  * Many-to-many links between Contacts ↔ Companies, Contacts ↔ Deals, and Companies ↔ Deals, including an `is_primary` flag (e.g., Primary Company on a Deal).

## 3. Workspace, Views & Command Dashboard
* **Navigation:** Collapsible left sidebar (Home, Contacts, Companies, Deals, Tasks, Segments, Marketing Emails, Workflows, Meetings, Data Imports, Settings) with user-pinned Bookmarks/Favorites.
* **Command Homepage & Reporting Dashboard:**
  * Default landing view aggregating: today's due/overdue Tasks (including bot-assigned tasks), active Deals snapshot (pipeline value by stage, deals needing attention), recent daily activity feed, and core reporting widgets (pipeline conversion, deal velocity, task completion rate, campaign metrics).
  * Expose `/dashboard/summary` and `/reports/query` API endpoints so AI bots can pull daily briefings and pipeline health metrics directly.
* **Table Views (Contacts & Companies):**
  * Search, multi-column sorting, column freezing, and inline cell editing.
  * **Saved Views** (named filter presets) and an **Advanced Filter Builder** supporting grouped AND/OR conditions (e.g., "Contacts associated with Company X" or "Created today").
* **Three-Column Record Detail View (Contacts, Companies, Deals):**
  * **Left Column:** Editable properties panel + quick-action bar (Log Note, Send Email, Schedule Meeting, Create Task).
  * **Center Column:** Unified Activity Timeline with filter subtabs (All, Notes, Emails, Calls, Tasks, Meetings).
  * **Right Column:** Associated record cards with one-click add/remove and "View all associated records" (opens a pre-filtered table view).
* **Dedicated Tasks Workspace:**
  * Central **Tasks** page with filterable **Task Views** (Due Today, Overdue, Assigned to Me, Bot-Generated, Completed).
  * Right-side slide-out drawer for quick task creation and **in-place editing** without recreating tasks.
  * One-click completion toggle that automatically logs a completion event on all linked Contact, Company, and Deal timelines.
* **Multi-Pipeline Kanban View (Deals):**
  * Support **multiple sales pipelines** with customizable, reorderable stages and explicit Won/Lost closing stages.
  * Drag-and-drop stage transitions (auto-logged to the Deal's activity timeline), collapsible stage columns displaying deal counts and value totals, plus search and filtering.

## 4. Bulk Import & Upsert Pipeline (UI + API)
* Accept CSV/JSON payloads for single-object (Contacts) or multi-object (Contacts + Companies in a single file to auto-link associations) imports.
* **Upsert Mode:** Create new records and update existing ones matched by unique keys (`email` for Contacts, `domain` for Companies).
* **Mapping & Safeguards:** Auto-map columns to target object properties with manual/API override across objects, plus a per-field `do_not_overwrite` flag to protect existing non-null values.
* **Auditability:** Store named/dated import jobs, allow optional Static Segment/list creation from an import, and return a structured summary (`rows_processed`, `records_created`, `records_updated`, `associations_created`, `errors`).

## 5. Segments Engine (Active & Static Lists)
* **Data Model:** `Segment` (`id`, `name`, `object_type`, `segment_type`: `ACTIVE` | `STATIC`, `filter_definition` as JSON AST of AND/OR property/association rules, `member_count`, `created_by`).
* **Behavior:**
  * **Active Segments:** Dynamically evaluated (or event-maintained) so records automatically enter or exit as properties change.
  * **Static Segments:** Point-in-time snapshot of matching record IDs saved at creation (modifiable manually or via API).
* **Live Match Preview:** While building rules in the UI (or via `POST /segments/preview`), return the live matching count and sample records before saving.
* Segments act as first-class inputs for Saved Views, Marketing Emails, and Workflow Triggers.

## 6. Communications & Scheduling Layer
* **1:1 Connected Inbox & Templates:**
  * Connect external email (Gmail/Outlook via OAuth or SMTP/IMAP) to send 1:1 emails directly from Contact/Deal records and auto-log threads to the Activity Timeline.
  * Reusable **Email Templates** with merge-field variables (e.g., `{{contact.first_name}}`, `{{company.name}}`) usable by both humans and AI bots.
* **1:Many Marketing Emails (Broadcasts):**
  * One-time campaign builder starting from selectable templates.
  * Fields: `subject_line`, `preview_text`, `sender_name`, `sender_email`, `reply_to`, `body_html`/`body_text`, `recipient_segment_ids`, and/or explicit `recipient_contact_ids`.
  * **Pre-Send Preview:** Render test previews with populated contact merge fields before sending.
  * **Scheduling & Approval:** Support `SEND_NOW`, `SCHEDULED`, and `PENDING_APPROVAL` states (so AI bots can draft broadcasts for human sign-off), and auto-log sent campaigns onto each recipient's timeline.
* **Calendar Sync & Public Booking Links:**
  * Two-way calendar sync (Google Calendar, etc.) to schedule meetings directly from a Contact record and log them on the timeline.
  * Shareable **Meeting Scheduling Link** with customizable availability windows, automated reminders, and real-time conflict checking against the synced calendar.

## 7. Workflow Automation Engine (Triggers → Sequential Actions)
* **Data Model:** `Workflow` (`id`, `name`, `object_type`, `status`: `DRAFT` | `ACTIVE` | `PAUSED`, `enrollment_triggers` JSON condition tree, `steps` ordered array of actions).
* **Enrollment Triggers & Previews:**
  * Trigger on property changes, Segment entry, Deal stage transitions, or task completions.
  * **Estimated Enrollment Preview:** Before activation (UI + `POST /workflows/estimate`), return the count of existing records matching the trigger.
* **Sequential Action Steps:**
  * Create/Assign Task (e.g., auto-create a follow-up call task).
  * Update record property or Deal stage.
  * Add/remove record from a Static Segment.
  * Send templated email.
  * **Outbound Webhook / Bot Handoff Action:** Emit a structured event payload to the external bot coordination platform so an AI agent can take over complex reasoning or multi-step execution when a CRM trigger fires.
* **Execution Logs:** Persist every enrollment and step outcome for auditability and debugging.

## 8. Users, Roles & Bot Authentication
* User directory with email invites, shareable invite links, and role-based access control (Super Admin vs. Standard User).
* **Bot / Service Account Support:** Scoped API keys / service tokens for the external bot coordination platform so AI agents can mutate schemas, upsert records, manage pipelines/segments/workflows, and assign tasks with full attribution of which agent performed each action.
