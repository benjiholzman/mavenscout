// The text model the engine uses. It looks at the model id of each request and sends the call to
// Bedrock or to the Anthropic API, so changing the model of a role is a setting (FIT_MODEL, TEXT_MODEL,
// EXTRACT_MODEL) and not a code change. Each client is built on its first use, so a deployment that
// only uses one of them needs nothing from the other.

import { createAnthropicTextModel, isAnthropicModelId } from './anthropic-model'
import { createBedrockTextModel, type TextModel } from './text-model'

export interface RoutedTextModelOptions {
  requestTimeoutMs?: number
  /** Replace a client, for tests. */
  bedrock?: TextModel
  anthropic?: TextModel
}

export function createRoutedTextModel(opts: RoutedTextModelOptions = {}): TextModel {
  let bedrock = opts.bedrock
  let anthropic = opts.anthropic
  return (req) => {
    if (isAnthropicModelId(req.modelId)) {
      anthropic ??= createAnthropicTextModel({ requestTimeoutMs: opts.requestTimeoutMs })
      return anthropic(req)
    }
    bedrock ??= createBedrockTextModel({ requestTimeoutMs: opts.requestTimeoutMs })
    return bedrock(req)
  }
}
