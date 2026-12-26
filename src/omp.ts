type PromptEvent = {systemPrompt: string[]}
type Extension = {
  on(event: 'before_agent_start', handler: (event: PromptEvent) => PromptEvent | undefined): void
}

export default function emojiExtension(omp: Extension) {
  const hint = process.env.TERN_EMOJI_HINT
  if (!hint) return
  omp.on('before_agent_start', ({systemPrompt}) => {
    if (!systemPrompt.some(part => part.includes(hint))) return {systemPrompt: [...systemPrompt, hint]}
  })
}
