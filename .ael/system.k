import ael
import ael.impl
import ael.ref

ael.Component("studio_server") {
    title = "Studio server"
    statement = "The server enforces local permissions and commits edits independently of the editor UI."
    forbids = [ael.Forbid(ref.component("studio_client")) { reason = "The npm CLI ships the server without the editor UI." }]
}

ael.Component("studio_client") {
    title = "Studio editor"
    statement = "The editor collects author input and shows approvals and write conflicts."
}

ael.Component("agents") {
    title = "Agent adapters"
    statement = "Adapters manage provider sessions and isolated drafts."
    forbids = [ael.Forbid(ref.component("studio_client")) { reason = "Headless agent sessions must run without the editor UI." }]
}

ael.Component("tooling") {
    title = "Engine, integrations and distribution"
    statement = "The remaining workspaces, scripts and site support game authoring, playback and distribution."
}

impl.Bind(ref.component("studio_server")) { owns = [impl.glob("packages/studio/src/server/**")] }
impl.Bind(ref.component("studio_client")) { owns = [impl.glob("packages/studio/src/client/**")] }
impl.Bind(ref.component("agents")) { owns = [impl.glob("packages/agents/src/**")] }
impl.Bind(ref.component("tooling")) { owns = [impl.glob("packages/**"), impl.glob("scripts/**"), impl.glob("site/**")] }

ael.Invariant("local_approval") {
    title = "Scheduled AI reviews need local approval"
    statement = "A copied schedule cannot authorize sending a script to an agent. Check the local grant again before sending."
    scope = [ref.component("studio_server")]
}

ael.Operation(ref.component("studio_server"), "review") {
    title = "Run a scheduled review"
    statement = "Validate permission on this device for the current project, agent, schedule and instructions."
    preserves = [ref.invariant("local_approval")]
}

impl.Bind(ref.component("studio_server").operation("review")) {
    code = [
        impl.symbol("LocalAiAccess.allowed", file = "packages/studio/src/server/ai-local.ts"),
        impl.symbol("RoutineRunner.review", file = "packages/studio/src/server/routines/runner.ts"),
    ]
}
impl.Bind(ref.invariant("local_approval")) {
    verified_by = [
        impl.file("packages/studio/test/ai-local.test.ts"),
        impl.file("packages/studio/test/routines.test.ts"),
        impl.file("packages/studio/test/ai-first-use-e2e.test.ts"),
    ]
}

ael.Invariant("preserve_edits") {
    title = "Protect edits made outside Studio"
    statement = "If the on-disk script changed since it was read, report a conflict and preserve the author's changes."
    scope = [ref.component("studio_server")]
}

ael.Operation(ref.component("studio_server"), "save") {
    title = "Save a scenario"
    statement = "Preserve the previous version and recheck the current file before replacing it."
    preserves = [ref.invariant("preserve_edits")]
}

impl.Bind(ref.component("studio_server").operation("save")) {
    code = [
        impl.symbol("replaceFile", file = "packages/studio/src/server/versions.ts"),
        impl.symbol("StudioWorkspace.write", file = "packages/studio/src/server/workspace.ts"),
        impl.symbol("keepVersion", file = "packages/studio/src/server/versions.ts"),
    ]
}
impl.Bind(ref.invariant("preserve_edits")) {
    verified_by = [
        impl.file("packages/studio/test/save-integrity.test.ts"),
        impl.file("packages/studio/test/workspace.test.ts"),
        impl.file("packages/studio/test/save-recovery-e2e.test.ts"),
    ]
}
