// Netlify Serverless Function: Inicia e acompanha a conversão limpa via JSON (Sem iframes, sem anúncios)
// Retorna link direto com Content-Disposition: attachment para download automático no computador.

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

const API_DOMAINS = ["p.savenow.to", "p.lbserver.xyz"];

function isAllowedProgressUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length > 1024) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return API_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch (_) {
    return false;
  }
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
    const query = event.queryStringParameters || {};
    let body = {};
    if (event.body) {
      if (event.body.length > 4096) {
        return {
          statusCode: 413,
          headers,
          body: JSON.stringify({ error: "Payload excede o limite permitido." }),
        };
      }
      try {
        body = JSON.parse(event.body) || {};
      } catch (_) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Formato JSON inválido na requisição." }),
        };
      }
    }

    const action =
      body.action || query.action || (query.jobId || body.jobId ? "progress" : "init");

    // --- ETAPA 2: CONSULTAR PROGRESSO DO JOB ---
    if (action === "progress") {
      const jobId = String(body.jobId || query.jobId || "").trim().slice(0, 128);
      const customProgressUrl = body.progressUrl || query.progressUrl;

      if (!jobId && !customProgressUrl) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "jobId obrigatório para consultar progresso." }),
        };
      }

      const urlsToTry = [];
      if (customProgressUrl && isAllowedProgressUrl(customProgressUrl)) {
        urlsToTry.push(customProgressUrl);
      }
      if (jobId) {
        for (const dom of API_DOMAINS) {
          urlsToTry.push(`https://${dom}/api/progress?id=${encodeURIComponent(jobId)}`);
        }
      }

      for (const progUrl of urlsToTry) {
        try {
          const r = await fetchWithTimeout(
            progUrl,
            {
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                Accept: "application/json",
              },
            },
            5000
          );
          if (!r.ok) continue;
          const data = await r.json();

          // progress vem de 0 a 1000
          const rawProg = typeof data.progress === "number" ? data.progress : 0;
          const percent = Math.min(100, Math.max(5, Math.round(rawProg / 10)));
          const isFinished = Boolean(data.download_url && Number(data.success) === 1);

          let finalDownloadUrl = data.download_url || null;
          if (
            !finalDownloadUrl &&
            Array.isArray(data.alternative_download_urls) &&
            data.alternative_download_urls.length > 0
          ) {
            finalDownloadUrl = data.alternative_download_urls[0].url || null;
          }

          return {
            statusCode: 200,
            headers,
            body: JSON.stringify({
              status: isFinished ? "completed" : "processing",
              progress: isFinished ? 100 : percent,
              downloadUrl: finalDownloadUrl,
              statusText: data.text || (isFinished ? "Concluído!" : "Processando mídia..."),
              error:
                Number(data.success) === 0 && data.text && rawProg === 1000
                  ? data.text
                  : null,
            }),
          };
        } catch (_) {}
      }

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          status: "processing",
          progress: 25,
          downloadUrl: null,
          statusText: "Preparando arquivo...",
        }),
      };
    }

    // --- ETAPA 1: INICIAR DOWNLOAD / TRANSCODIFICAÇÃO ---
    const targetUrl = String(body.url || query.url || "").trim();
    const mode = body.mode === "audio" || query.mode === "audio" ? "audio" : "video";
    const quality = String(body.quality || query.quality || "1080");
    const trimStart = String(body.trimStart || query.trimStart || "").slice(0, 16);
    const trimEnd = String(body.trimEnd || query.trimEnd || "").slice(0, 16);

    if (!targetUrl || !isSafePublicHttpUrl(targetUrl)) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "URL pública válida (http/https) é obrigatória." }),
      };
    }

    // 1. Se for TikTok, tenta resolução instantânea sem marca d'água via TikWM
    if (targetUrl.toLowerCase().includes("tiktok.com")) {
      try {
        const tikRes = await fetchWithTimeout(
          `https://www.tikwm.com/api/?url=${encodeURIComponent(targetUrl)}`,
          {},
          5500
        );
        const tikJson = await tikRes.json();
        if (tikJson && tikJson.data) {
          const d = tikJson.data;
          // Prioriza d.play (H.264 avc1 universal p/ Holyrics) sobre d.hdplay (frequentemente HEVC/ByteVC1 incompatível)
          const directUrl = mode === "audio" ? d.music : d.play || d.hdplay;
          if (directUrl) {
            return {
              statusCode: 200,
              headers,
              body: JSON.stringify({
                status: "completed",
                progress: 100,
                downloadUrl: directUrl,
                title: d.title || "TikTok Video",
                thumbnail: d.cover || d.origin_cover || null,
                filename: `${(d.title || "tiktok_media").slice(0, 60)}.${
                  mode === "audio" ? "mp3" : "mp4"
                }`,
              }),
            };
          }
        }
      } catch (_) {}
    }

    // 2. Inicia job JSON direto nos servidores de transcodificação (Suporta YouTube, Instagram, Facebook, X, Vimeo, etc.)
    // Nota: na API online, "4k" entrega container WebM (VP9), que não roda no Holyrics como MP4.
    // Para vídeo MP4 online, limitamos aos perfis H.264 MP4 nativos ("1080", "720", "480", "360").
    const formatParam =
      mode === "audio"
        ? "mp3"
        : ["1080", "720", "480", "360"].includes(quality)
        ? quality
        : "1080";

    for (const domain of API_DOMAINS) {
      try {
        const apiUrl = new URL(`https://${domain}/api/v2/download`);
        apiUrl.searchParams.set("button", "1");
        apiUrl.searchParams.set("format", formatParam);
        apiUrl.searchParams.set("url", targetUrl);
        if (trimStart) apiUrl.searchParams.set("start_time", trimStart);
        if (trimEnd) apiUrl.searchParams.set("end_time", trimEnd);

        const r = await fetchWithTimeout(
          apiUrl.toString(),
          {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
              Accept: "application/json",
            },
          },
          6000
        );

        if (!r.ok) continue;
        const data = await r.json();

        if (data && data.id) {
          const safeProgUrl =
            data.progress_url && isAllowedProgressUrl(data.progress_url)
              ? data.progress_url
              : `https://${domain}/api/progress?id=${encodeURIComponent(data.id)}`;
          return {
            statusCode: 200,
            headers,
            body: JSON.stringify({
              status: "polling",
              jobId: data.id,
              progressUrl: safeProgUrl,
              title: data.title || data.info?.title || null,
              thumbnail: data.thumbnail_url || data.info?.image || null,
              progress: 10,
            }),
          };
        }
      } catch (_) {}
    }

    return {
      statusCode: 502,
      headers,
      body: JSON.stringify({
        error:
          "Não foi possível iniciar o processamento deste link no momento. Verifique se o vídeo é público.",
      }),
    };
  } catch (_) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "Erro interno ao processar download.",
      }),
    };
  }
}
