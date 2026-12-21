import { Rpc } from "@opencode/plugin/rpc"

// RPC contract between the server part (src/index.ts) and the GUI (gui/init.ts).
//
// Every method reports failures inside its output ({ status: "error", message })
// so the GUI can always show a readable message. OAuth tokens never appear in
// any output: the GUI only gets account names, plan names and percentages.

const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: "object",
  properties,
  required,
})

const status = { type: "string", enum: ["ok", "error"] }

const usageWindow = obj(
  {
    id: { type: "string" },
    label: { type: "string" },
    percent: { type: "number" },
    resetsAt: { type: ["string", "null"] },
  },
  ["id", "label", "percent", "resetsAt"],
)

const profile = obj(
  {
    name: { type: "string" },
    subscription: { type: ["string", "null"] },
    active: { type: "boolean" },
    // Holds the same Claude account as another saved login (see "conflicts").
    duplicate: { type: "boolean" },
  },
  ["name", "subscription", "active", "duplicate"],
)

export const ClaudeAccounts = Rpc.define({
  id: "claude-accounts",
  methods: {
    // Usage of one saved account (default: the active login).
    get: {
      input: { type: "object", properties: { force: { type: "boolean" }, profile: { type: "string" } }, additionalProperties: false },
      output: obj(
        {
          status,
          message: { type: "string" },
          profile: { type: ["string", "null"] },
          fetchedAt: { type: "number" },
          warning: { type: "number" },
          critical: { type: "number" },
          windows: { type: "array", items: usageWindow },
        },
        ["status", "fetchedAt", "warning", "critical", "windows"],
      ),
    },

    // Saved accounts: ~/.claude/.credentials.json.<name>
    list: {
      input: { type: "object", additionalProperties: false },
      output: obj(
        {
          status,
          message: { type: "string" },
          // Saved account that holds the active login, or null.
          active: { type: ["string", "null"] },
          // There is an active login, but it isn't saved under any name.
          unsaved: { type: "boolean" },
          // Groups of saved names that hold the same Claude account.
          conflicts: { type: "array", items: { type: "array", items: { type: "string" } } },
          profiles: { type: "array", items: profile },
        },
        ["status", "profiles"],
      ),
    },

    // Make a saved account the active Claude Code login.
    switch: {
      input: { type: "object", properties: { profile: { type: "string" } }, required: ["profile"], additionalProperties: false },
      output: obj({ status, message: { type: "string" }, active: { type: ["string", "null"] } }, ["status"]),
    },

    // Save the active Claude Code login under a new name.
    save: {
      input: { type: "object", properties: { profile: { type: "string" } }, required: ["profile"], additionalProperties: false },
      output: obj({ status, message: { type: "string" }, active: { type: ["string", "null"] } }, ["status"]),
    },
  },
  events: {},
})
