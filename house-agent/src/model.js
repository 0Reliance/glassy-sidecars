'use strict'

/**
 * The model the house agent thinks with, from whichever provider the group chose. It is always
 * the group's own: their Ollama, their server, or their key. Glassy never supplies one (C1).
 *
 *   ollama             Ollama on the box (default address http://localhost:11434)
 *   openai-compatible  LM Studio, vLLM, llama.cpp, OpenRouter or any server that speaks that API
 *   anthropic          the group's own Claude key
 *   openai             the group's own OpenAI key
 *   google             the group's own Gemini key
 */

const PROVIDERS = ['ollama', 'openai-compatible', 'anthropic', 'openai', 'google']

function createModel({ provider = 'ollama', model, baseUrl, apiKey } = {}) {
  if (!model) throw new Error('Name a model (HOUSE_AGENT_MODEL).')
  switch (provider) {
    case 'ollama': {
      const { createOllama } = require('ai-sdk-ollama')
      return createOllama({ baseURL: baseUrl || 'http://localhost:11434', ...(apiKey ? { apiKey } : {}) })(model)
    }
    case 'openai-compatible': {
      if (!baseUrl) throw new Error('An OpenAI-compatible server needs its address (HOUSE_AGENT_BASE_URL).')
      const { createOpenAICompatible } = require('@ai-sdk/openai-compatible')
      return createOpenAICompatible({ name: 'group-server', baseURL: baseUrl, apiKey: apiKey || 'none' })(model)
    }
    case 'anthropic': {
      const { createAnthropic } = require('@ai-sdk/anthropic')
      return createAnthropic({ apiKey: needKey(apiKey, provider), ...(baseUrl ? { baseURL: baseUrl } : {}) })(model)
    }
    case 'openai': {
      const { createOpenAI } = require('@ai-sdk/openai')
      return createOpenAI({ apiKey: needKey(apiKey, provider), ...(baseUrl ? { baseURL: baseUrl } : {}) })(model)
    }
    case 'google': {
      const { createGoogleGenerativeAI } = require('@ai-sdk/google')
      return createGoogleGenerativeAI({ apiKey: needKey(apiKey, provider) })(model)
    }
    default:
      throw new Error(`Unknown provider "${provider}". Use one of: ${PROVIDERS.join(', ')}.`)
  }
}

function needKey(apiKey, provider) {
  if (!apiKey) throw new Error(`The ${provider} provider needs the group's own key (HOUSE_AGENT_API_KEY).`)
  return apiKey
}

module.exports = { PROVIDERS, createModel }
