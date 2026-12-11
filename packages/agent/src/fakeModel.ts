/** Test helper, not exported from index: a scripted model behind an OpenAI-style chat endpoint. */
export type FakeReply =
  | { tool: string; args: object | string; extra?: { tool: string; args: object }[] }
  | { text: string }
  | { status: number; code?: string; headers?: Record<string, string>; body?: object }
  | 'hang'

/** Answers each request with `script(prompt, callIndex)`; a script that throws plays a network error. */
export function fakeModel(script: (prompt: string, call: number) => FakeReply, o: { routedVia?: string; bodyModel?: string } = {}) {
  const prompts: string[] = []
  const bodies: any[] = []
  const fetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body))
    bodies.push(body)
    prompts.push(body.messages[0].content)
    const r = script(body.messages[0].content, prompts.length - 1)
    if (r === 'hang') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
    if ('status' in r) return new Response(JSON.stringify(r.body ?? { error: { code: r.code } }), { status: r.status, headers: r.headers })
    const message = 'text' in r ? { content: r.text } : {
      content: null,
      tool_calls: [r, ...(r.extra ?? [])].map((c) => ({ type: 'function', function: { name: c.tool, arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args) } })),
    }
    return new Response(JSON.stringify({ model: o.bodyModel, choices: [{ message }], usage: { total_tokens: 100 } }), {
      headers: o.routedVia ? { 'x-routed-via': o.routedVia } : {},
    })
  }) as unknown as typeof globalThis.fetch
  return { fetch, prompts, bodies }
}
