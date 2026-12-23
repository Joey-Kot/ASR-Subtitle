export function local(): Promise<{
  base: string
  ws: string
  logs: {
    mode: string
    protocol: boolean
    frames: number
    first: number
    commits: number
    closed: boolean
  }[]
  peers: Set<import('ws').WebSocket>
  activity: {
    uploads: number
    events: number
    inputs: { keys: string[]; roles: string[] }[]
    texts: {
      path: string
      body: Record<string, any>
      auth: string[]
      extra: boolean
      tenant?: string
      version?: string
      dash?: string
      accept: string
    }[]
  }
  answers: string[]
  close(): void
}>
