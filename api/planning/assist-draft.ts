import { GoogleGenAI, Type } from '@google/genai';

const CANDIDATE_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

function buildFallbackPlanningDraft(docType: string, contexto: Record<string, any>) {
  const componente = String(contexto?.componenteCurricular || 'componente curricular').trim();
  const serie = String(contexto?.anoSerie || contexto?.turmaNome || 'turma').trim();
  const bimestre = String(contexto?.bimestre || 'bimestre').trim();

  if (docType === 'guia_aprendizagem') {
    const conteudos: string[] = Array.isArray(contexto?.conteudos) ? contexto.conteudos.filter(Boolean) : [];
    const objetivos: string[] = Array.isArray(contexto?.objetivos) ? contexto.objetivos.filter(Boolean) : [];
    const temasDestaque = conteudos.slice(0, 4).join('; ') || `os temas essenciais de ${componente}`;
    const objetivoDestaque = objetivos[0] || `desenvolver as aprendizagens essenciais previstas para ${serie}`;
    return {
      justificativa: `Neste ${bimestre}, em ${componente} (${serie}), vamos explorar ${temasDestaque}. Esse percurso foi planejado para fortalecer seu protagonismo, ampliar seu repertório crítico e garantir avanço nas habilidades prioritárias do Currículo Paulista, com foco em ${objetivoDestaque}.`,
      aproximacaoCotidiano: `Os conteúdos estudados dialogam diretamente com situações do seu dia a dia, ajudando você a interpretar informações, resolver problemas reais e argumentar com clareza a partir dos conhecimentos de ${componente}.`,
      metodologia: `As aulas combinarão exposição dialogada, leitura compartilhada, análise de situações-problema, atividades em duplas ou grupos produtivos, uso do Material Digital SEDUC-SP e sistematização coletiva com devolutivas contínuas.`,
      ambientesAprendizagem: `Sala de aula, sala de leitura/biblioteca, laboratório de informática/tablets e espaços coletivos da escola.`,
      criteriosAvaliacao: `A avaliação será contínua, formativa e somativa, considerando participação, registros no caderno, atividades em aula, trabalhos práticos, Prova Paulista e avaliação bimestral alinhada às aprendizagens essenciais do ${bimestre}.`,
    };
  }

  if (docType === 'plano_aula_quinzenal') {
    const aulas: Array<Record<string, any>> = Array.isArray(contexto?.aulas) ? contexto.aulas : [];
    const hasSaresp = aulas.some(a => a.cobrancaSaresp || a.descritorSaresp);
    const hasSaeb = aulas.some(a => a.cobrancaSaeb || a.descritorSaeb);
    const hasPp = aulas.some(a => a.cobrancaProvaPaulista || a.descritorProvaPaulista);
    const extTags = [hasSaresp ? 'SARESP' : '', hasSaeb ? 'SAEB' : '', hasPp ? 'Prova Paulista' : ''].filter(Boolean);

    return {
      estrategias: [
        `A) Sensibilização e conhecimentos prévios: acolhimento da turma, apresentação dos objetivos da quinzena em ${componente} (${serie}) e retomada dialogada.`,
        `B) Problematização e análise guiada: leitura compartilhada e exploração do Material Digital SEDUC-SP e Livro do Estudante com perguntas disparadoras.`,
        `C) Mediação ativa e prática colaborativa: resolução orientada de atividades em duplas/grupos com intervenção docente.`,
        `D) Consolidação e verificação: socialização, registro síntese no caderno${extTags.length > 0 ? ` e questões comentadas no formato ${extTags.join('/')}` : ''}.`,
      ].join('\n'),
      avaliacao: `Verificação formativa contínua durante a mediação em sala, conferência dos registros no caderno e atividades vinculadas aos objetivos das ${aulas.length} aula(s) selecionadas${extTags.length > 0 ? ` (foco em ${extTags.join(', ')})` : ''}.`,
      adaptacaoCurricular: `Rota Pedagógica Adaptada: comandos curtos passo a passo, apoio visual (esquemas e palavras-chave na lousa), agrupamento produtivo com colega monitor, tempo flexibilizado e verificação estruturada.`,
      etapasPorAula: aulas.map((a, idx) => {
        const num = String(a.aulaNumero || idx + 1);
        const titulo = String(a.titulo || `Aula ${num}`).trim();
        const objetivo = String(a.objetivos || `consolidar os conceitos centrais de ${titulo}`).trim();
        return {
          aulaNumero: num,
          etapas: [
            {
              titulo: '1. Etapa de Sensibilização',
              tempoSugerido: '5 minutos',
              topicos: `• Acolhimento e apresentação do tema "${titulo}".\n• Pergunta disparadora na lousa para ativar conhecimentos prévios.`,
            },
            {
              titulo: '2. Problematização e Análise',
              tempoSugerido: '15 minutos',
              topicos: `• Leitura orientada no Material Digital / Livro do Estudante.\n• Destaque dos conceitos ligados ao objetivo: ${objetivo}.`,
            },
            {
              titulo: '3. Mediação e Prática Orientada',
              tempoSugerido: '15 minutos',
              topicos: `• Resolução guiada de atividade prática em duplas produtivas com acompanhamento docente.\n• Retomada imediata das dúvidas recorrentes.`,
            },
            {
              titulo: '4. Consolidação e Verificação',
              tempoSugerido: '10 minutos',
              topicos: `• Correção coletiva dialogada e síntese no caderno.\n• Checagem rápida de compreensão ao final da aula.`,
            },
          ],
        };
      }),
    };
  }

  const aulas: Array<Record<string, any>> = Array.isArray(contexto?.aulas) ? contexto.aulas : [];
  return {
    sugestoes: aulas.map((a, idx) => {
      const num = String(a.aulaNumero || String(idx + 1).padStart(2, '0'));
      const rawConteudo = String(a.conteudo || `Aula ${num}`).split('\n')[0].trim();
      const shortTopic = rawConteudo.length > 110 ? `${rawConteudo.slice(0, 107)}...` : rawConteudo;
      const focoList = [
        a.focoSaresp ? 'SARESP' : '',
        a.focoSaeb ? 'SAEB' : '',
        a.focoProvaPaulista ? 'Prova Paulista' : '',
      ].filter(Boolean);

      return {
        aulaNumero: num,
        estrategiasDidaticas:
          focoList.length > 0
            ? `Aula dialogada com problematização sobre "${shortTopic}", leitura orientada e resolução comentada de questões no formato ${focoList.join('/')}.`
            : `Aula dialogada e problematização sobre "${shortTopic}", leitura orientada, atividade prática em duplas e sistematização coletiva na lousa.`,
        recursosPedagogicos:
          String(a.recursosPedagogicos || '').trim() ||
          (focoList.length > 0
            ? `Material Digital SEDUC-SP, Livro do Estudante, lousa e itens de revisão (${focoList.join('/')}).`
            : 'Material Digital SEDUC-SP, Livro do Estudante, caderno e lousa.'),
        avaliacao:
          String(a.avaliacao || '').trim() ||
          `Verificação formativa da participação, registros no caderno e atividades sobre "${shortTopic}"${focoList.length > 0 ? ` (${focoList.join(' / ')})` : ''}.`,
      };
    }),
  };
}

export default async function handler(req: any, res: any) {
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { docType, contexto, allowAi } = body;

  if (!docType || !contexto || typeof contexto !== 'object') {
    return res.status(400).json({ error: 'Tipo de documento e contexto curricular são obrigatórios.' });
  }

  if (!['guia_aprendizagem', 'plano_aula_quinzenal', 'plano_ensino'].includes(docType)) {
    return res.status(400).json({ error: 'Tipo de documento inválido para rascunho assistido.' });
  }

  // Modo curricular determinístico (custo zero) quando IA não está habilitada explicitamente
  if (allowAi !== true) {
    return res.status(200).json({
      success: true,
      mode: 'curricular_padrao',
      draft: buildFallbackPlanningDraft(docType, contexto),
    });
  }

  const apiKey = process.env.GEMINI_API_KEY || '';
  if (!apiKey) {
    return res.status(503).json({
      error: 'Serviço de IA não configurado no servidor. Verifique a variável GEMINI_API_KEY.',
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

  const saebApplicable = Boolean(contexto.saebApplicable);
  const externalPolicyNote = saebApplicable
    ? 'Avaliações externas aplicáveis a este componente: SARESP, SAEB (exclusivo de Língua Portuguesa e Matemática) e Prova Paulista.'
    : 'Avaliações externas aplicáveis a este componente: SARESP e Prova Paulista. ATENÇÃO: NÃO mencione SAEB para este componente (SAEB aplica-se exclusivamente a Língua Portuguesa e Matemática).';

  const pedagogicalSystemInstruction = [
    'Você é um(a) Coordenador(a) Pedagógico(a) Sênior especialista em planejamento escolar da Educação Básica Brasileira e da Rede Estadual Paulista (SEDUC-SP / Programa Ensino Integral - PEI).',
    'DIRETRIZES OBRIGATÓRIAS DE PLANEJAMENTO PEDAGÓGICO:',
    '1. Alinhamento rigoroso à BNCC, ao Currículo Paulista, ao Guia do Currículo Priorizado e às diretrizes de avaliação formativa, recuperação contínua e Desenho Universal para a Aprendizagem (DUA).',
    '2. REGRA ESTRITA ANTI-ALUCINAÇÃO: utilize EXCLUSIVAMENTE os conteúdos, aulas, aprendizagens essenciais, habilidades prévias e descritores fornecidos no contexto JSON. É proibido inventar códigos de habilidades, datas de provas, páginas de livros ou descritores inexistentes.',
    '3. Praticidade e aplicabilidade real em sala de aula: evite jargões vazios, frases genéricas ou repetições mecânicas; escreva propostas concretas, claras e executáveis pelo professor.',
    `4. ${externalPolicyNote}`,
    '5. Responda sempre em português do Brasil culto, objetivo e ESTRITAMENTE no formato JSON solicitado pelo schema.',
  ].join('\n');

  let prompt = '';
  let responseSchema: any = null;

  if (docType === 'guia_aprendizagem') {
    prompt = `TAREFA: Elaborar os textos oficiais do **GUIA DE APRENDIZAGEM (Modelo PEI — 8 Blocos)** em linguagem acolhedora, motivadora e acessível, falando diretamente com o estudante ("você", "vamos explorar") e transparente para as famílias.

CONTEXTO CURRICULAR OFICIAL (ÚNICA FONTE DE VERDADE):
- Componente Curricular: ${contexto.componenteCurricular || ''}
- Ano/Série: ${contexto.anoSerie || ''}
- Bimestre: ${contexto.bimestre || ''}
- Conteúdos / Temas do Bimestre: ${JSON.stringify(contexto.conteudos || [])}
- Objetivos / Aprendizagens Essenciais: ${JSON.stringify(contexto.objetivos || [])}
- Aprendizagens Essenciais do Guia (com foco em avaliações externas): ${JSON.stringify(contexto.aprendizagensEssenciaisGuia || [])}
- Datas Avaliativas já mapeadas: ${JSON.stringify(contexto.datasAvaliativas || [])}
- Fontes de Pesquisa locais já listadas: ${contexto.fontesPesquisa || ''}

DIRETRIZES POR CAMPO DO JSON:
- justificativa (Bloco 1 · 1 parágrafo de 4 a 6 linhas): explique ao estudante por que estudar esses temas neste bimestre, conectando os conteúdos listados ao desenvolvimento de sua autonomia e protagonismo (mencione SARESP/Prova Paulista${saebApplicable ? '/SAEB' : ''} apenas se houver itens sinalizados).
- aproximacaoCotidiano (Bloco 2 · 1 parágrafo de 4 a 5 linhas): demonstre de forma concreta como os temas específicos deste bimestre aparecem no dia a dia, na escola, na comunidade ou no mundo do trabalho do estudante.
- metodologia (Bloco 5 · 1 parágrafo de 4 a 6 linhas): descreva como as aulas serão conduzidas com metodologias ativas (problematização, trabalho colaborativo, leitura orientada, uso do Material Digital SEDUC-SP, devolutivas formativas e prática de questões).
- ambientesAprendizagem (Bloco 6 · 1 a 2 frases): indique os espaços escolares coerentes com os temas (sala de aula, sala de leitura/biblioteca, laboratório de informática/ciências, espaços coletivos).
- criteriosAvaliacao (Bloco 7 · 1 parágrafo de 4 a 5 linhas): explique com clareza e transparência como o estudante será avaliado de forma contínua, formativa e somativa (participação, registros, atividades práticas, recuperação contínua, Prova Paulista e avaliação bimestral).
- fontesPesquisa (Bloco 8 · lista curta com marcadores "• "): organize e refine as fontes oficiais para o estudante (Material Digital SEDUC-SP, Livro do Estudante, CMSP e recursos indicados no contexto, sem inventar links ou títulos externos).`;

    responseSchema = {
      type: Type.OBJECT,
      properties: {
        justificativa: { type: Type.STRING },
        aproximacaoCotidiano: { type: Type.STRING },
        metodologia: { type: Type.STRING },
        ambientesAprendizagem: { type: Type.STRING },
        criteriosAvaliacao: { type: Type.STRING },
        fontesPesquisa: { type: Type.STRING },
      },
    };
  } else if (docType === 'plano_aula_quinzenal') {
    prompt = `TAREFA: Elaborar o detalhamento pedagógico completo do **PLANO DE AULA QUINZENAL (Padrão SEDUC-SP + DUA)** baseado EXCLUSIVAMENTE nas aulas e habilidades selecionadas.

CONTEXTO CURRICULAR OFICIAL (ÚNICA FONTE DE VERDADE):
- Componente Curricular: ${contexto.componenteCurricular || ''}
- Ano/Série / Turma: ${contexto.turmaNome || contexto.anoSerie || ''}
- Bimestre: ${contexto.bimestre || ''} | Quinzena: ${contexto.quinzenaNumero || ''}ª (${contexto.periodoData || 'período não informado'})
- Número de aulas previstas: ${contexto.numeroAulasPrevistas || ''}
- Aprendizagem Essencial: ${contexto.aprendizagemEssencial || ''}
- Habilidades Prévias: ${contexto.habilidadesPrevias || JSON.stringify(contexto.habilidadesPreviasGuia || [])}
- Aulas selecionadas: ${JSON.stringify(contexto.aulas || [])}

DIRETRIZES POR CAMPO DO JSON:
- estrategias: texto estruturado com itens A, B, C e D (A - Sensibilização e ativação de conhecimentos prévios; B - Problematização e análise orientada; C - Mediação ativa e prática colaborativa; D - Consolidação, sistematização e verificação) articulados especificamente às aulas da quinzena.
- avaliacao: proposta objetiva de avaliação formativa e somativa alinhada aos objetivos das aulas selecionadas e aos descritores de avaliações externas presentes (SARESP/Prova Paulista${saebApplicable ? '/SAEB' : ''}), prevendo recuperação contínua.
- adaptacaoCurricular: "Rota Pedagógica Adaptada" prática fundamentada no DUA (Desenho Universal para a Aprendizagem), com estratégias concretas de acesso (comandos fracionados, apoios visuais/esquemas, agrupamento produtivo, flexibilização de tempo e múltiplas formas de registro/expressão) respeitando a faixa etária da turma.
- etapasPorAula: para CADA aula informada (preservando exatamente o mesmo aulaNumero e a mesma ordem), gere 5 etapas sequenciais que totalizem 50 minutos (alinhadas ao Material Digital quando presente no campo "materialDigital" da aula):
  1. "1. Etapa de Sensibilização" ("5 minutos") — incorporar o "Para começar" / técnica ativa e níveis cognitivos (Grupo 1: Identificar / Grupo 2: Relacionar)
  2. "2. Etapa de Conflito Cognitivo e Problematização" ("15 minutos") — problematização, vídeos/fontes do Material Digital e análise (Grupo 3: Analisar)
  3. "3. Etapa de Mediação e Aprofundamento" ("15 minutos") — "Foco no conteúdo", "Pause e responda" e "Dinâmica de condução"
  4. "4. Etapa de Consolidação e Aplicação Prática" ("10 minutos") — atividade exata de "Na prática" e correção coletiva
  5. "5. Etapa de Encerramento" ("5 minutos") — síntese ("Encerramento"/"Resumo") e "Trilha de exercícios"
  Em cada etapa, escreva em "topicos" 2 a 3 ações práticas com marcador "• " diretamente ligadas ao título, objetivo, Material Digital e descritor daquela aula.`;

    responseSchema = {
      type: Type.OBJECT,
      properties: {
        estrategias: { type: Type.STRING },
        avaliacao: { type: Type.STRING },
        adaptacaoCurricular: { type: Type.STRING },
        etapasPorAula: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              aulaNumero: { type: Type.STRING },
              etapas: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    titulo: { type: Type.STRING },
                    tempoSugerido: { type: Type.STRING },
                    topicos: { type: Type.STRING },
                  },
                },
              },
            },
          },
        },
      },
    };
  } else {
    prompt = `TAREFA: Refinar e preencher as colunas operacionais do **PLANO DE ENSINO BIMESTRAL (Tabela Oficial de 6 Colunas — SEDUC-SP)** com foco em execução realista em sala de aula.

CONTEXTO CURRICULAR OFICIAL (ÚNICA FONTE DE VERDADE):
- Componente Curricular: ${contexto.componenteCurricular || ''}
- Ano/Série / Turma: ${contexto.turmaNome || contexto.anoSerie || ''}
- Bimestre: ${contexto.bimestre || ''} (${contexto.periodoInicio || ''} a ${contexto.periodoFim || ''})
- Aprendizagens Essenciais do Guia: ${JSON.stringify(contexto.aprendizagensEssenciaisGuia || [])}
- Aulas do Plano de Ensino: ${JSON.stringify(contexto.aulas || [])}

DIRETRIZES PARA CADA AULA (retorne exatamente o mesmo aulaNumero para todas as aulas enviadas):
- estrategiasDidaticas (1 a 2 frases objetivas): metodologia ativa adequada ao conteúdo daquela aula específica (ex.: problematização inicial, leitura orientada, análise de fontes/dados, resolução em duplas, sistematização); quando a aula tiver focoSaresp, ${saebApplicable ? 'focoSaeb, ' : ''}ou focoProvaPaulista, inclua explicitamente a prática/resolução comentada de itens nesse formato.
- recursosPedagogicos (1 frase objetiva): aproveite os recursos já informados na aula e complemente com materiais coerentes (Material Digital SEDUC-SP, Livro do Estudante, lousa, fichas/esquemas, projetor).
- avaliacao (1 a 2 frases objetivas): indique claramente COMO verificar se o objetivo daquela aula foi atingido (evidência observável de aprendizagem, registro, atividade prática ou checagem rápida), preservando os descritores de avaliações externas quando presentes.`;

    responseSchema = {
      type: Type.OBJECT,
      properties: {
        sugestoes: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              aulaNumero: { type: Type.STRING },
              estrategiasDidaticas: { type: Type.STRING },
              recursosPedagogicos: { type: Type.STRING },
              avaliacao: { type: Type.STRING },
            },
          },
        },
      },
    };
  }

  let lastError: any = null;
  for (const model of CANDIDATE_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction: pedagogicalSystemInstruction,
          responseMimeType: 'application/json',
          responseSchema,
        },
      });
      const rawText = (response.text || '').trim();
      if (rawText) {
        const parsed = JSON.parse(rawText);
        return res.status(200).json({ success: true, mode: 'ia', model, draft: parsed });
      }
    } catch (err: any) {
      lastError = err;
      console.warn(`Vercel planning/assist-draft model ${model} failed:`, err?.message || err);
    }
  }

  const status = lastError?.status && lastError.status >= 400 && lastError.status < 600 ? lastError.status : 502;
  return res.status(status).json({
    error:
      status === 429
        ? 'Limite temporário de requisições da IA atingido. Aguarde alguns segundos e tente novamente.'
        : lastError?.message || 'Não foi possível gerar o rascunho assistido no momento.',
  });
}
