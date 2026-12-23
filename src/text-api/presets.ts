import { assert } from '../infra/common'

// The same catalog as Audiobook Studio's text_api::PRESETS. Runtime only
// depends on local data, not the reference checkout or a vendor registry.
export type Protocol =
  'chat' | 'responses' | 'messages' | 'gemini' | 'dash_text' | 'dash_multimodal' | 'mini_max'
type Auth = 'bearer' | 'api-key' | 'x-api-key' | 'x-goog-api-key'
function preset<T extends string>(
  id: T,
  label: string,
  base: string,
  path: string,
  protocol: Protocol,
  auth: Auth,
) {
  return { id, label, base, path, protocol, auth }
}

export const presets = [
  preset(
    'openai-compatible',
    '自定义 · OpenAI 兼容 Chat Completions',
    '',
    '/v1/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'openai-chat',
    'OpenAI · Chat Completions',
    'https://api.openai.com',
    '/v1/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'openai-responses',
    'OpenAI · Responses',
    'https://api.openai.com',
    '/v1/responses',
    'responses',
    'bearer',
  ),
  preset(
    'azure-chat',
    'Azure OpenAI · Chat Completions',
    '',
    '/openai/v1/chat/completions',
    'chat',
    'api-key',
  ),
  preset(
    'azure-responses',
    'Azure OpenAI · Responses',
    '',
    '/openai/v1/responses',
    'responses',
    'api-key',
  ),
  preset(
    'anthropic',
    'Anthropic Claude · Messages',
    'https://api.anthropic.com',
    '/v1/messages',
    'messages',
    'x-api-key',
  ),
  preset(
    'gemini',
    'Google Gemini · generateContent',
    'https://generativelanguage.googleapis.com',
    '/v1beta/models/{model}:generateContent',
    'gemini',
    'x-goog-api-key',
  ),
  preset(
    'vertex',
    'Google Vertex AI · generateContent',
    '',
    '/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:generateContent',
    'gemini',
    'bearer',
  ),
  preset(
    'xai-chat',
    'xAI Grok · Chat Completions',
    'https://api.x.ai',
    '/v1/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'xai-responses',
    'xAI Grok · Responses',
    'https://api.x.ai',
    '/v1/responses',
    'responses',
    'bearer',
  ),
  preset(
    'dashscope-text',
    '阿里云百炼 Qwen · 文本生成',
    'https://dashscope.aliyuncs.com',
    '/api/v1/services/aigc/text-generation/generation',
    'dash_text',
    'bearer',
  ),
  preset(
    'dashscope-multimodal',
    '阿里云百炼 Qwen · 多模态生成',
    'https://dashscope.aliyuncs.com',
    '/api/v1/services/aigc/multimodal-generation/generation',
    'dash_multimodal',
    'bearer',
  ),
  preset(
    'kimi-chat',
    '月之暗面 Kimi · Chat Completions',
    'https://api.moonshot.ai',
    '/v1/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'kimi-responses',
    '月之暗面 Kimi · Responses',
    'https://api.moonshot.ai',
    '/v1/responses',
    'responses',
    'bearer',
  ),
  preset(
    'zai-chat',
    '智谱 Z.AI · GLM Chat Completions',
    'https://open.bigmodel.cn',
    '/api/paas/v4/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'deepseek-chat',
    'DeepSeek · Chat Completions',
    'https://api.deepseek.com',
    '/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'deepseek-responses',
    'DeepSeek · Responses',
    'https://api.deepseek.com',
    '/responses',
    'responses',
    'bearer',
  ),
  preset(
    'ark-chat',
    '火山方舟 · Chat Completions',
    'https://ark.cn-beijing.volces.com',
    '/api/v3/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'ark-responses',
    '火山方舟 · Responses',
    'https://ark.cn-beijing.volces.com',
    '/api/v3/responses',
    'responses',
    'bearer',
  ),
  preset(
    'baidu-qianfan',
    '百度千帆 · Chat Completions',
    'https://qianfan.baidubce.com',
    '/v2/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'tencent-tokenhub',
    '腾讯云 TokenHub · Chat Completions',
    'https://tokenhub.tencentmaas.com',
    '/v1/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'minimax',
    'MiniMax · ChatCompletion V2',
    'https://api.minimax.io',
    '/v1/text/chatcompletion_v2',
    'mini_max',
    'bearer',
  ),
  preset(
    'mistral',
    'Mistral AI · Chat Completions',
    'https://api.mistral.ai',
    '/v1/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'groq',
    'GroqCloud · Chat Completions',
    'https://api.groq.com',
    '/openai/v1/chat/completions',
    'chat',
    'bearer',
  ),
  preset(
    'cohere',
    'Cohere · Compatibility API',
    'https://api.cohere.ai',
    '/compatibility/v1/chat/completions',
    'chat',
    'bearer',
  ),
] as const

export type Preset = (typeof presets)[number]
export function presetFor(id: string = 'openai-compatible'): Preset {
  const preset = presets.find((p) => p.id === id)
  assert(preset, '未知的文本 API 预设')
  return preset
}
