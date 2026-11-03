// Netlify Serverless Function: Obtém metadados do vídeo ou playlist (YouTube, TikTok, Instagram, X, Vimeo, etc.)

const ALLOWED_ORIGINS = new Set([
  "https://multimidiadownloadesperanca.netlify.app",
  "http://localhost:8888",
  "http://localhost:3000",
  "http://127.0.0.1:8888",
]);

function buildCorsHeaders(event) {
  const origin = event?.headers?.origin || event?.headers?.Origin || "";
  const allowedOrigin = ALLOWED_ORIGINS.has(origin)
    ? origin
    : "https://multimidiadownloadesperanca.netlify.app";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
    "Content-Type": "application/json; charset=utf-8",
  };
}

function isSafePublicHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length > 2048) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== "80" && u.port !== "443") return false;

    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      h === "localhost" ||
      h === "0.0.0.0" ||
      h === "::1" ||
      h === "::" ||
      h.startsWith("fe80:") ||
      h.startsWith("fc") ||
      h.startsWith("fd") ||
      h.startsWith("127.") ||
      h.startsWith("10.") ||
      h.startsWith("192.168.") ||
      h.startsWith("169.254.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(h) ||
      /^\d+$/.test(h) ||
      h.endsWith(".internal") ||
      h.endsWith(".local") ||
      !h.includes(".")
    ) {
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

function extractYouTubeId(url) {
  try {
    const u = new URL(url);
    let candidate = null;
    if (u.hostname.includes("youtu.be")) {
      candidate = u.pathname.slice(1).split("/")[0];
    } else if (u.searchParams.get("v")) {
      candidate = u.searchParams.get("v");
    } else {
      const shortsMatch = u.pathname.match(/\/(shorts|embed|live)\/([^/?&]+)/);
      if (shortsMatch) candidate = shortsMatch[2];
    }
    return candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate) ? candidate : null;
  } catch (_) {
    return null;
  }
}

function detectPlatform(url) {
  const lower = url.toLowerCase();
  if (lower.includes("youtube.com") || lower.includes("youtu.be")) return "YouTube";
  if (lower.includes("tiktok.com")) return "TikTok";
  if (lower.includes("instagram.com")) return "Instagram";
  if (lower.includes("twitter.com") || lower.includes("x.com")) return "Twitter / X";
  if (lower.includes("facebook.com") || lower.includes("fb.watch")) return "Facebook";
  if (lower.includes("vimeo.com")) return "Vimeo";
  if (lower.includes("soundcloud.com")) return "SoundCloud";
  if (lower.includes("twitch.tv")) return "Twitch";
  return "Web Video";
}

async function fetchWithTimeout(resource, options = {}, timeout = 6500) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(resource, {
      ...options,
      signal: controller.signal,
    });
    clearTimeout(id);
    return response;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

export async function handler(event) {
  const headers = buildCorsHeaders(event);

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }

  if (event.httpMethod !== "GET" && event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Método HTTP não permitido." }),
    };
  }

  try {
    let targetUrl = event.queryStringParameters?.url;
    if (!targetUrl && event.body) {
      if (event.body.length > 4096) {
        return {
          statusCode: 413,
          headers,
          body: JSON.stringify({ error: "Payload excede o limite permitido." }),
        };
      }
      try {
        const parsed = JSON.parse(event.body);
        targetUrl = parsed?.url;
      } catch (_) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Formato JSON inválido na requisição." }),
        };
      }
    }

    targetUrl = typeof targetUrl === "string" ? targetUrl.trim() : "";

    if (!targetUrl || !isSafePublicHttpUrl(targetUrl)) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "URL pública válida (http/https) é obrigatória." }),
      };
    }

    const platform = detectPlatform(targetUrl);
    const ytId = extractYouTubeId(targetUrl);

    // 1. Se for TikTok, tenta API TikWM para obter dados completos e link sem marca d'água
    if (platform === "TikTok") {
      try {
        const tikRes = await fetchWithTimeout(
          `https://www.tikwm.com/api/?url=${encodeURIComponent(targetUrl)}`
        );
        const tikJson = await tikRes.json();
        if (tikJson && tikJson.data) {
          const d = tikJson.data;
          return {
            statusCode: 200,
            headers,
            body: JSON.stringify({
              title: d.title || "Vídeo do TikTok",
              author: d.author?.nickname || d.author?.unique_id || "TikTok",
              thumbnail: d.cover || d.origin_cover,
              duration: d.duration || 0,
              platform,
              url: targetUrl,
              directVideoUrl: d.play,
              directAudioUrl: d.music,
            }),
          };
        }
      } catch (_) {}
    }

    // 2. Se for YouTube, tenta Piped API para metadados detalhados + durações + streams
    if (ytId) {
      const pipedInstances = [
        "https://pipedapi.kavin.rocks",
        "https://pipedapi.tokhmi.xyz",
        "https://pipedapi.moomoo.me",
      ];

      for (const base of pipedInstances) {
        try {
          const r = await fetchWithTimeout(`${base}/streams/${encodeURIComponent(ytId)}`, {}, 4000);
          if (r.ok) {
            const data = await r.json();
            if (data && data.title) {
              return {
                statusCode: 200,
                headers,
                body: JSON.stringify({
                  id: ytId,
                  title: data.title,
                  author: data.uploader || "YouTube",
                  thumbnail:
                    data.thumbnailUrl ||
                    `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
                  duration: data.duration || 0,
                  platform: "YouTube",
                  url: targetUrl,
                }),
              };
            }
          }
        } catch (_) {}
      }
    }

    // 3. Fallback universal via NoEmbed / OEmbed (funciona para YouTube, Vimeo, SoundCloud, Twitter, etc.)
    try {
      const noembedRes = await fetchWithTimeout(
        `https://noembed.com/embed?url=${encodeURIComponent(targetUrl)}`,
        {},
        5000
      );
      if (noembedRes.ok) {
        const oe = await noembedRes.json();
        if (oe && !oe.error && oe.title) {
          return {
            statusCode: 200,
            headers,
            body: JSON.stringify({
              id: ytId,
              title: oe.title,
              author: oe.author_name || platform,
              thumbnail:
                oe.thumbnail_url ||
                (ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : null),
              duration: 0,
              platform,
              url: targetUrl,
            }),
          };
        }
      }
    } catch (_) {}

    // 4. Fallback garantido para YouTube ID
    if (ytId) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          id: ytId,
          title: `Vídeo do YouTube (${ytId})`,
          author: "YouTube",
          thumbnail: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
          duration: 0,
          platform: "YouTube",
          url: targetUrl,
        }),
      };
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        title: `Mídia de ${platform}`,
        author: platform,
        thumbnail: null,
        duration: 0,
        platform,
        url: targetUrl,
      }),
    };
  } catch (_) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "Falha ao processar informações do link.",
      }),
    };
  }
}
