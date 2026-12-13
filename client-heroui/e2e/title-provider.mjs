// Keep side-chat title generation local even when other Codex scenarios send a message.
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';

createServer(async (request, response) => {
  if (request.url === '/ready') return response.end('ok');
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    return response.writeHead(404).end();
  }
  const body = await json(request).catch(() => null);
  const prompt = body?.messages?.find(message => message.role === 'user')?.content;
  if (body?.model !== 'openai/gpt-6-luna' || !prompt?.includes('12月去滑雪')) {
    return response.writeHead(400).end();
  }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({
    choices: [{ message: { role: 'assistant', content: '十二月滑雪计划' } }],
    usage: { prompt_tokens: 40, completion_tokens: 8, total_tokens: 48 },
  }));
}).listen(Number(process.argv[2]), '127.0.0.1');
