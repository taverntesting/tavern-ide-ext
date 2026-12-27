package io.github.taverntesting.tavern

import java.io.File

// VS Code's YAML server removes the tag: "!anyint" becomes "", "!include x.yaml" becomes "x.yaml" and
// "!int '{x}'" becomes "{x}". Other text must not match, or "status_code: abc" would be valid.
// The file extensions are the ones that "!include" accepts in tavern/_core/loader.py.
private const val TAGGED_VALUE =
  """^$|^\{.*\}$|^-?\d*\.?\d+$|^([Tt]rue|[Ff]alse)$|\.(ya?ml|json|graphql|star)$"""

// Tavern keeps anchors between documents, but the server does not: an alias to an earlier document
// becomes its name without the "*". Tavern's tests only do this for mappings, such as whole stages.
private const val TAGGED_MAPPING = """^\S+$|$TAGGED_VALUE"""

/** Arguments: the output file, the core schema, then the schema of each backend. */
fun main(args: Array<String>) {
  val (output, core) = args
  val backends = args.drop(2).map { File(it).readText() }
  File(output).writeText(buildTavernSchema(File(core).readText(), backends, TAGGED_VALUE, TAGGED_MAPPING))
}
