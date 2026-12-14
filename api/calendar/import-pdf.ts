import { GoogleGenAI, Type } from '@google/genai';

const MAX_BASE64_LENGTH = 22 * 1024 * 1024; // ~15 MB binário em Base64

export default async function handler(req: any, res: any) {
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { fileBase64, fileName, targetYear } = body;

    if (!fileBase64 || typeof fileBase64 !== 'string') {
      return res.status(400).json({ error: 'Arquivo PDF do calendário não recebido ou inválido.' });
    }

    const cleanBase64 = fileBase64.replace(/^data:application\/pdf;base64,/i, '').trim();
    if (!cleanBase64) {
      return res.status(400).json({ error: 'Conteúdo Base64 do PDF está vazio.' });
    }

    if (cleanBase64.length > MAX_BASE64_LENGTH) {
      return res.status(413).json({ error: 'O arquivo PDF excede o limite de 15 MB.' });
    }

    const apiKey = process.env.GEMINI_API_KEY || '';
    if (!apiKey) {
      return res.status(503).json({
        error: 'Serviço de leitura de PDF indisponível no servidor. Verifique a variável GEMINI_API_KEY.',
      });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const yearHint = Number(targetYear) || new Date().getFullYear() || 2026;
    const safeFileName = typeof fileName === 'string' ? fileName.slice(0, 180) : 'calendario_sed.pdf';

    const extractionPrompt = `Analise o arquivo PDF do Calendário Escolar da SED (Secretaria Escolar Digital / SEDUC-SP) em anexo ("${safeFileName}") e extraia com precisão o ano letivo, as datas dos bimestres e TODOS os feriados, recessos, férias, sábados letivos, reposições, conselhos de classe e reuniões pedagógicas/planejamentos constantes no documento.

REGRAS ESTRITAS DE FIDELIDADE (ZERO ALUCINAÇÃO):
1. Extraia EXCLUSIVAMENTE datas e eventos que constam literalmente no PDF enviado. JAMAIS invente datas.
2. Formato de TODAS as datas: "YYYY-MM-DD" (ex.: "${yearHint}-02-03").
3. Bimestres ("bimesters"):
   - Se o PDF indicar início e término do 1º, 2º, 3º e 4º bimestres (id: "1B", "2B", "3B", "4B"), extraia exatamente as datas em "startDate" e "endDate".
   - Se algum bimestre não estiver claramente indicado, omita-o da lista.
4. Eventos ("events"):
   - Classifique cada evento no campo "type" usando EXATAMENTE um dos valores:
     - "feriado": feriados nacionais, estaduais, municipais ou pontos facultativos sem aula (countsAsSchoolDay = false)
     - "recesso": recessos escolares ou suspensão de aulas (countsAsSchoolDay = false)
     - "ferias": férias escolares docentes/discentes (countsAsSchoolDay = false)
     - "sabado_letivo": sábados letivos ou eventos escolares de sábado que contam como dia letivo (countsAsSchoolDay = true)
     - "reposicao": dias de reposição de aula (countsAsSchoolDay = true)
     - "conselho_classe": conselhos de classe / série (countsAsSchoolDay = true se letivo no documento, ou false se especificado como não letivo)
     - "reuniao_pedagogica": planejamento, replanejamento, reunião de pais/mestres, formação pedagógica (countsAsSchoolDay = false quando sem aula para alunos, true quando letivo)
   - Se o evento abranger um intervalo contínuo de datas (ex.: Recesso de 15/07 a 26/07), preencha "date" com a data inicial e "endDate" com a data final. Se for um único dia, deixe "endDate" vazio "".
   - Escreva um "title" objetivo e fiel ao PDF (ex.: "Feriado - Tiradentes", "Recesso Escolar", "Replanejamento", "Sábado Letivo - Festa da Família").
5. Em "warnings", informe brevemente qualquer observação ou trecho ilegível (ou lista vazia se tudo estiver claro).`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: cleanBase64,
            },
          },
          {
            text: extractionPrompt,
          },
        ],
      },
      config: {
        systemInstruction:
          'Você é um extrator de alta precisão para Calendários Escolares Oficiais da SED (SEDUC-SP). Retorne exclusivamente JSON estruturado fiel ao PDF enviado, sem alucinar datas.',
        responseMimeType: 'application/json',
        seed: 42,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            year: {
              type: Type.INTEGER,
              description: 'Ano letivo principal identificado no calendário PDF (ex: 2026)',
            },
            bimesters: {
              type: Type.ARRAY,
              description: 'Datas de início e fim dos bimestres identificados no PDF',
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING, description: '1B, 2B, 3B ou 4B' },
                  name: { type: Type.STRING, description: 'Nome do bimestre' },
                  startDate: { type: Type.STRING, description: 'Data de início YYYY-MM-DD' },
                  endDate: { type: Type.STRING, description: 'Data de término YYYY-MM-DD' },
                },
              },
            },
            events: {
              type: Type.ARRAY,
              description: 'Lista de eventos escolares extraídos do PDF',
              items: {
                type: Type.OBJECT,
                properties: {
                  date: { type: Type.STRING, description: 'Data inicial YYYY-MM-DD' },
                  endDate: { type: Type.STRING, description: 'Data final YYYY-MM-DD ou vazio' },
                  title: { type: Type.STRING, description: 'Descrição fiel do evento' },
                  type: { type: Type.STRING, description: 'Categoria do evento' },
                  countsAsSchoolDay: { type: Type.BOOLEAN, description: 'Se conta como dia letivo' },
                },
              },
            },
            warnings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Avisos sobre trechos ambíguos ou ilegíveis.',
            },
          },
        },
      },
    });

    const rawText = (response.text || '').trim();
    if (!rawText) {
      return res.status(422).json({ error: 'Não foi possível extrair dados deste PDF de calendário.' });
    }

    const parsed = JSON.parse(rawText);
    const validTypes = new Set([
      'feriado',
      'recesso',
      'ferias',
      'sabado_letivo',
      'reposicao',
      'conselho_classe',
      'reuniao_pedagogica',
    ]);
    const validBimIds = new Set(['1B', '2B', '3B', '4B']);
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;

    const bimesters = Array.isArray(parsed.bimesters)
      ? parsed.bimesters
          .filter(
            (b: any) =>
              b &&
              validBimIds.has(String(b.id || '').toUpperCase()) &&
              dateRe.test(String(b.startDate || '')) &&
              dateRe.test(String(b.endDate || ''))
          )
          .map((b: any) => ({
            id: String(b.id).toUpperCase(),
            name: String(b.name || '').trim() || `${String(b.id).charAt(0)}º Bimestre`,
            startDate: String(b.startDate),
            endDate: String(b.endDate),
          }))
      : [];

    const events = Array.isArray(parsed.events)
      ? parsed.events
          .filter(
            (ev: any) =>
              ev &&
              dateRe.test(String(ev.date || '')) &&
              String(ev.title || '').trim().length > 0
          )
          .map((ev: any, idx: number) => {
            const rawType = String(ev.type || 'feriado').trim().toLowerCase();
            const type = validTypes.has(rawType) ? rawType : 'feriado';
            const endDateRaw = String(ev.endDate || '').trim();
            const validEnd =
              dateRe.test(endDateRaw) && endDateRaw >= String(ev.date)
                ? endDateRaw
                : undefined;
            const countsAsSchoolDay =
              typeof ev.countsAsSchoolDay === 'boolean'
                ? ev.countsAsSchoolDay
                : type === 'sabado_letivo' || type === 'reposicao' || type === 'conselho_classe';
            return {
              id: `sed-${Date.now()}-${idx}`,
              date: String(ev.date),
              endDate: validEnd,
              title: String(ev.title).trim(),
              type,
              countsAsSchoolDay,
            };
          })
      : [];

    return res.status(200).json({
      year: Number(parsed.year) >= 2020 && Number(parsed.year) <= 2035 ? Number(parsed.year) : yearHint,
      bimesters,
      events,
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
    });
  } catch (err: any) {
    console.error('Vercel calendar import-pdf error:', err);
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    const msg =
      status === 429
        ? 'Limite de requisições da API atingido ao ler o PDF do calendário. Aguarde alguns instantes e tente novamente.'
        : err?.message || 'Erro ao interpretar o arquivo PDF do calendário SED.';
    return res.status(status).json({ error: msg });
  }
}
