import { Plugin } from "@opencode/plugin"
import { ASSISTANT_INSTRUCTION, linkify } from "./shared"

type Options = {
  /** Also ask the model to write absolute paths as links. Default: true. */
  assistant?: boolean
  /** Log hook activity to the OpenCode server log. Default: false. */
  debug?: boolean
}

export default Plugin.define({
  id: "opencode-openfile",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const debug = options.debug === true
    const log = (message: string) => {
      if (debug) console.log(`[openfile] ${message}`)
    }

    // Paths the user pastes or types become links in the transcript.
    await ctx.session.hook("prompt", (event) => {
      const before = event.prompt.text
      event.prompt.text = linkify(before)
      if (event.prompt.text !== before) log(`prompt hook: linkified ${before.length} chars`)
    })

    // Assistant text is stored before any plugin sees it, so the only way to get
    // links there is to ask for them.
    if (options.assistant !== false) {
      await ctx.session.hook("context", (event) => {
        event.system.push({ type: "text", text: ASSISTANT_INSTRUCTION })
        log(`context hook: instruction added (${event.system.length} system parts)`)
      })
    }
  },
})
