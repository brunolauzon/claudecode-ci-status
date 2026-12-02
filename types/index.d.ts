export type Tone = 'success' | 'error' | 'warning' | 'subtle'

export type View = {
  icon: string
  label: string
  tone: Tone
  where: string
  url: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'ci-status': { view: View | null }
  }
}
