# Phase 9 · Roles and permissions

A role combines reusable instructions with one fixed permission preset. You
choose the source session and task each time. For example, a reviewer can
inspect two named files without getting search or editing tools. An editor
can change the exact files you name in an isolated checkout.

## Enable Roles

In the web launcher, set `DSH_PRO_AGENTS=on` and `DSH_PRO_PROFILES=on`.
**Roles** appears beside **Delegate task** in **Agents**. The signed-in
owner can open it. Set `DSH_PRO_PROFILES=off` or leave it unset to remove
the control and the profile service on the next start. Your saved roles
stay in the private QomposerChat home. Standard delegation remains available when
Agents is enabled.

**Teams** also needs `DSH_PRO_TEAMS=on`. Ordinary teams and comparisons
keep their existing permissions. The SDK and ACP diagnostics identify the
web launch settings. Neither interface starts profiled workers.

## Choose what a role can do

| Permission preset | Model tools | Standalone workspace |
| --- | --- | --- |
| Read files | `read` | Current workspace, read-only |
| Search and read | `read`, `grep`, `glob` | Current workspace, read-only |
| Edit existing files | Search and read plus `edit` | Isolated checkout with existing assigned files |
| Edit and create files | Edit existing files plus `write` | Isolated checkout with assigned paths |

- **Code reviewer** starts with Read files. Include the exact paths in the
  task. Paths in prose guide the reviewer. They do not limit which files it
  can read within the source session permissions.
- **Researcher** starts with Search and read. Use it to trace a caller or
  find related code.
- **UI implementer** starts with Edit existing files. It can search for
  context and change existing assigned files. It cannot create a file.

Open a role to see its origin, instructions, tools and enabled state.
Expand **Permission presets** to disable an entire preset across all roles.
Turn off one role to leave the others available. Changing or disabling a
role stops queued and active work that depends on it, including a team
waiting for approval. Disabling a preset does the same for all its roles.
Existing edits stay in place. Re-enabling a preset does not enable roles
you switched off individually or restart an interrupted run.

## Save and delegate

1. Choose **New role**, give it a name, write its instructions and select
   a preset. A saved or edited role starts disabled. Review the details,
   then choose **Enable role**. The library holds up to 32 saved copies in
   addition to the three built-ins. Built-ins can be turned off but not
   overwritten.
2. Expand the enabled role and choose **Delegate**. Select an idle local
   Standard session outside plan mode. The role inherits the parent’s model
   and billing route. A read-only source can only delegate read-only work.
   Writers need Workspace Write with Ask and a clean Git project.
3. Describe the task and, for writers, list 1–16 exact editable files, one
   per line. Existing files must be read before editing. A new file must
   still be absent when created. The editor cannot use a shell, patches,
   nested agents or a different model.
4. Set the request and time limits. Defaults are 12 requests and 20 minutes.
   A writer can have a separate read-only reviewer within that budget. QomposerChat
   reserves two requests for the reviewer. Allow room for reading, editing
   and the editor's final response. Attempts and retries count.
5. Choose **Preview run**, check the billing route, instructions, tools,
   files and limits, then confirm and choose **Start task**. A model run may
   incur charges. Viewing and editing the role library makes no model calls.
   Changing the source selection or the saved library invalidates a pending
   approval.
6. Use **Delegated tasks** for progress, cancellation and the worker
   conversation. Successful writers leave uncommitted changes for manual
   review. A saved role never authorizes a broader follow-up or an automatic
   merge.

The host checks the parent and worker at dispatch. Tool restrictions apply
to both the serialized model request and native execution. A role cannot
grant access that the parent lacks. A blocked read or an approval-only
permission probe fails closed. Profiled sessions skip automatic indexing,
project recall and automatic shell verification. Profile diagnostics omit
instructions, tasks, paths and source text. Native session history still
contains the actual conversation, so keep secrets out of role definitions.

## Reuse roles on a team

From **Teams → New team → Preview plan**, check **Use saved roles**. Assign a
compatible role to at least one task. Researchers and reviewers can use
read-only presets. Implementers and integrators can use writing presets.
Testers retain their one approved command. Each assignment still follows
the team's file ownership, dependency and review gates.

Review the instructions, tools and billing route. Changing a selection,
reloading roles or editing the plan clears consent. The host checks the
approved library and source revisions before allocating work. Edit-only
files must exist when their wave starts, so a predecessor can create a file
for a later task. A repair uses the most restrictive assigned writer preset.

## Import a project definition

For reusable project instructions, put a [JSON example](../examples/roles.json)
at `.orbit/roles.json` in that project. Each definition has exactly
`name`, `instructions` and `preset`. The preset IDs are `read`, `research`,
`edit` and `write`.

```json
{
  "version": 1,
  "roles": [
    {
      "name": "Release reviewer",
      "instructions": "Check the release notes against the named files. Flag unsupported claims.",
      "preset": "read"
    }
  ]
}
```

Choose **Import role**, select the source, then **Preview project roles**.
Check the digest, instructions and tools. Select one definition, confirm
that you reviewed it and choose **Import disabled copy**. QomposerChat rechecks
the bytes and permissions at import. Later project edits cannot silently
update an imported copy.

The project file is data only. It cannot specify executable code, commands,
permissions beyond the preset, model choices or extension locations.
QomposerChat accepts strict UTF-8 JSON up to 64 KiB with 1–12 roles, unique names
up to 60 characters and instructions up to 2,000 characters. Duplicate
keys, unexpected fields, linked files and ambiguous paths are rejected.
The host reads this file only for an explicit preview or import.

## Optional executable role extension

The extension point produces role definitions only. It is intentionally
narrower than a general-purpose plugin system. It accepts no project
scripts, JavaScript modules, network callbacks or host tools. Use the JSON
format above for ordinary shared instructions.

An operator can review a local WebAssembly module, independently verify
its SHA-256, and place the exact file at `pro/extensions/roles.wasm` under
the private QomposerChat home. Review the code before trusting a digest. A digest
identifies the reviewed bytes, without assessing what they do.

Enable `DSH_PRO_ROLE_EXTENSIONS=on` and set
`DSH_PRO_ROLE_EXTENSION_SHA256` to the approved 64-character lowercase hex
digest in the desktop launcher. Both are required in addition to Roles.
The browser and project cannot set the pin. Every preview and import
verifies the bytes before compilation. Listing roles never opens the file.
Changing the module requires a new approval and launcher restart. Set the
extension switch to `off` to block loading. Previously imported copies
remain data in the library and can be disabled or removed separately.

The [author example](../examples/role-extension.mjs) creates a tiny
`roles.wasm` and prints its digest when run manually with Node in a new
empty folder. QomposerChat never runs the authoring script. The accepted module
exports one fixed 64 KiB page as `memory` and a single `roles() → i32`
function. The result is the byte length of the JSON starting at offset
zero. The host restricts the module to 80 KiB, the function body to 4 KiB
and execution to a disposable worker with a one-second deadline. The
format allows straight-line integer operations and byte access, with no
imports, start function, WASI or memory growth. The output goes through
the same data validation and disabled-copy workflow as project imports.

## Verification

The [web tests](../test/profile-wire.test.js) run a real web host with
scripted loopback replies. They inspect actual tool declarations, sandbox
and approval modes, individual file bytes, saved role state and stale
consent. The [permission tests](../test/profile-authority.test.js) also
hold requests open during revocation, exercise a read-only parent and
verify the trusted extension path. These checks require no provider
credentials and do not measure live model quality.
