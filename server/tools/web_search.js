const name = 'web_search';
const MAX_RESULTS = 5;

const definition = {
  name,
  description: 'Search the web for current or recent information. Returns titles, URLs, and short snippets.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'A concise web search query.' },
    },
    required: ['query'],
  },
};

async function execute({ query }) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new Error('Search query must be a non-empty string.');
  }
  if (!process.env.TAVILY_API_KEY) {
    throw new Error('Web search is disabled because TAVILY_API_KEY is not configured.');
  }

  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.TAVILY_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: query.trim(),
      search_depth: 'basic',
      max_results: MAX_RESULTS,
      include_answer: false,
      include_raw_content: false,
    }),
  });

  if (!response.ok) {
    throw new Error(`Tavily search failed with status ${response.status}.`);
  }

  const data = await response.json();
  const results = (data.results || []).slice(0, MAX_RESULTS).map(result => ({
    title: String(result.title || '').slice(0, 300),
    url: String(result.url || ''),
    snippet: String(result.content || '').slice(0, 600),
  }));

  return {
    results,
    sources: results.map(({ title, url }) => ({ title, url })),
  };
}

module.exports = {
  ...definition,
  isEnabled: () => Boolean(process.env.TAVILY_API_KEY),
  execute,
};
