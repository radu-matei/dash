package config

// Offline summaries of https://github.com/spinframework/spin-environments/tree/59dceea3a5de1cedf3db2e73cdbab10729396fcb/envs
// Apache-2.0 (see LICENSE). Adapted for display: keep only qualified WIT
// names, trigger capabilities and configuration limits. Metadata and package
// locations are omitted. Match exact IDs only, including unversioned IDs.
const targetSnapshotRevision = "59dceea3a5de1cedf3db2e73cdbab10729396fcb"

var targetSnapshot = map[string]string{
	"akamai-functions": `
[configuration]
key_value_stores = ["default"]
sqlite_databases = []
ai_models = []
[triggers.http]
worlds = ["akamai:functions/http-trigger-async@1.2.0", "akamai:functions/http-trigger-async-v032@1.2.0", "akamai:functions/http-trigger-async-rc20260315@1.2.0", "akamai:functions/http-trigger@1.2.0", "akamai:functions/http-trigger-rc20231018@1.2.0", "akamai:functions/http-trigger-rc20231110@1.2.0", "akamai:functions/http-trigger-legacy@1.2.0", "akamai:functions/http-trigger-async@1.1.1", "akamai:functions/http-trigger-async-rc20260315@1.1.1", "akamai:functions/http-trigger@1.1.1", "akamai:functions/http-trigger-rc20231018@1.1.1", "akamai:functions/http-trigger-rc20231110@1.1.1", "akamai:functions/http-trigger-legacy@1.1.1", "akamai:functions/http-trigger-async@1.1.0", "akamai:functions/http-trigger-async-rc20260315@1.1.0", "akamai:functions/http-trigger@1.0.0", "akamai:functions/http-trigger-rc20231018@1.0.0", "akamai:functions/http-trigger-rc20231110@1.0.0", "akamai:functions/http-trigger-legacy@1.0.0"]
capabilities = ["local_service_chaining", "middleware"]
`,
	"containerd-shim-spin@0.27.2": `
[default]
worlds = ["spinkube:containerd-shim-spin/platform@0.27.2"]
[triggers.http]
worlds = ["spinkube:containerd-shim-spin/http-trigger-async@0.27.2", "spinkube:containerd-shim-spin/http-trigger-async-rc20260315@0.27.2", "spinkube:containerd-shim-spin/http-trigger@0.27.2", "spinkube:containerd-shim-spin/http-trigger-rc20231018@0.27.2", "spinkube:containerd-shim-spin/http-trigger-rc20231110@0.27.2", "spinkube:containerd-shim-spin/http-trigger-legacy@0.27.2"]
capabilities = ["local_service_chaining", "middleware"]
[triggers.redis]
worlds = ["spinkube:containerd-shim-spin/redis-trigger@0.27.2", "spinkube:containerd-shim-spin/redis-trigger-legacy@0.27.2"]
[triggers.mqtt]
worlds = ["spinkube:containerd-shim-spin/mqtt-trigger@0.27.2", "spinkube:containerd-shim-spin/mqtt-trigger-legacy@0.27.2"]
[triggers.sqs]
worlds = ["spinkube:containerd-shim-spin/sqs-trigger@0.27.2"]
[triggers.command]
worlds = ["spinkube:containerd-shim-spin/command-trigger-async@0.27.2", "spinkube:containerd-shim-spin/command-trigger@0.27.2"]
`,
	"containerd-shim-spin@0.28.0": `
[default]
worlds = ["spinkube:containerd-shim-spin/platform@0.28.0"]
[triggers.http]
worlds = ["spinkube:containerd-shim-spin/http-trigger-async@0.28.0", "spinkube:containerd-shim-spin/http-trigger-async-rc20260315@0.28.0", "spinkube:containerd-shim-spin/http-trigger@0.28.0", "spinkube:containerd-shim-spin/http-trigger-rc20231018@0.28.0", "spinkube:containerd-shim-spin/http-trigger-rc20231110@0.28.0", "spinkube:containerd-shim-spin/http-trigger-legacy@0.28.0"]
capabilities = ["local_service_chaining", "middleware"]
[triggers.redis]
worlds = ["spinkube:containerd-shim-spin/redis-trigger@0.28.0", "spinkube:containerd-shim-spin/redis-trigger-legacy@0.28.0"]
[triggers.mqtt]
worlds = ["spinkube:containerd-shim-spin/mqtt-trigger@0.28.0", "spinkube:containerd-shim-spin/mqtt-trigger-legacy@0.28.0"]
[triggers.sqs]
worlds = ["spinkube:containerd-shim-spin/sqs-trigger@0.28.0"]
[triggers.command]
worlds = ["spinkube:containerd-shim-spin/command-trigger-async@0.28.0", "spinkube:containerd-shim-spin/command-trigger@0.28.0"]
`,
	"spin-up@3.2": `
[default]
worlds = ["spin:up/platform@3.2.0"]
[triggers.http]
worlds = ["spin:up/http-trigger@3.2.0"]
capabilities = ["local_service_chaining"]
`,
	"spin-up@3.4": `
[default]
worlds = ["spin:up/platform@3.4.0"]
[triggers.http]
worlds = ["spin:up/http-trigger@3.4.0"]
capabilities = ["local_service_chaining"]
`,
	"spin-up@3.5": `
[default]
worlds = ["spin:up/platform@3.5.0"]
[triggers.http]
worlds = ["spin:up/http-trigger@3.5.0", "spin:up/http-trigger@3.4.0"]
capabilities = ["local_service_chaining"]
`,
	"spin-up@3.6": `
[default]
worlds = ["spin:up/platform@3.6.0"]
[triggers.http]
worlds = ["spin:up/http-trigger@3.6.0", "spin:up/http-trigger@3.4.0"]
capabilities = ["local_service_chaining"]
`,
}
