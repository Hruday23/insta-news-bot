export async function getInstantArticle() {
  const rawInput = (process.env.INSTANT_URL || '').trim();
  if (!rawInput) return null;

  const urlMatch = rawInput.match(/https?:\/\/[^\s"'<>]+/i);
  if (!urlMatch) {
    throw new Error(`No valid URL found in INSTANT_URL: ${rawInput}`);
  }
  const targetUrl = urlMatch[0];

  console.log('[Instant Mode] Fetching shared article:', targetUrl);
  const res = await fetch(targetUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while fetching ${targetUrl}`);
  }

  const html = await res.text();
  const pick = (re) => (html.match(re)?.[1] || '').replace(/\s+/g, ' ').trim();

  const title =
    pick(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    pick(/<title[^>]*>([^<]+)<\/title>/i);
  const description =
    pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i) ||
    pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
  const image =
    pick(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
    pick(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);

  if (!title) {
    throw new Error('Could not extract article title from HTML');
  }

  return {
    title,
    description,
    image,
    link: res.url || targetUrl,
    isInstant: true,
  };
}