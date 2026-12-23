import { plain, Problem } from '../infra/common'
import { validate } from './spec'

// Accept a single JSON document, optionally copied from a Markdown code block.
export function readJSON(text: string): unknown {
  const raw = text.trim()
  return JSON.parse(
    raw.startsWith('```') && raw.endsWith('```') ? raw.slice(3, -3).replace(/^json\b/i, '') : raw,
  )
}

export function workflowValue(value: unknown): unknown {
  // Load only the declaration, never the surrounding profile, credentials or test state.
  if (!plain(value) || 'schemaVersion' in value || 'mode' in value) return value
  if ('status' in value && value.status !== 'ready') return value
  return value.spec ?? value.workflow ?? value.provider ?? value
}

export function parseWorkflow(text: string) {
  let value: unknown
  try {
    value = readJSON(text)
  } catch {
    throw new Problem('Workflow JSON 格式不正确，请检查引号、括号和逗号。')
  }
  const spec = workflowValue(value)
  validate(spec)
  return spec
}
