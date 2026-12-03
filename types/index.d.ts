export type Tone = 'success' | 'error' | 'warning' | 'subtle'

export type Live = { text: string; tone: Tone }

export type View = {
  icon: string
  label: string
  tone: Tone
  where: string
  url: string | null
  live: Live | null
}

declare module 'claude-code' {
  interface PluginState {
    'ci-status': { view: View | null }
  }
}
