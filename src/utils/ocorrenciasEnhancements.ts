import { useEffect, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import type { OcorrenciaRecord, TratativaFamilia } from '../data/ocorrenciasDefaults';
import type { School, SchoolCalendarConfig, Student, UserSession } from '../types';
import { getBimesterForDate, getLocalTodayISO, normalizeCalendarDate } from './calendarUtils';
import { formatDateBr as sharedFormatDateBr } from './dateUtils';

/**
 * Chips rápidos de tipificação escolar + frases-base opcionais (100% locais / offline-friendly)
 */
export interface QuickTypificationChip {
  id: string;
  label: string;
  matchKeywords: string[];
  fallbackOcorrencia: string;
  suggestedMedidaKeywords?: string[];
  basePhrases: string[];
}

export const QUICK_TYPIFICATION_CHIPS: QuickTypificationChip[] = [
  {
    id: 'conflito_pares',
    label: 'Conflito entre pares',
    matchKeywords: ['conflito', 'agress', 'colega', 'briga', 'desentendimento'],
    fallbackOcorrencia: 'Conflito entre pares / desentendimento com colega',
    suggestedMedidaKeywords: ['conversa', 'mediação', 'advertência'],
    basePhrases: [
      'Durante a atividade em sala, houve desentendimento verbal entre colegas, sendo necessária intervenção docente imediata para restabelecer o diálogo.',
      'Estudante envolveu-se em conflito com colega durante a aula, sendo acolhido(a) e orientado(a) sobre os combinados de convivência escolar.',
    ],
  },
  {
    id: 'uso_celular',
    label: 'Uso indevido de celular',
    matchKeywords: ['celular', 'eletrônic', 'eletronic', 'fone', 'aparelho'],
    fallbackOcorrencia: 'Uso indevido de celular/fone em aula',
    suggestedMedidaKeywords: ['celular', 'guarda', 'advertência', 'conversa'],
    basePhrases: [
      'Estudante utilizou aparelho celular sem autorização pedagógica durante a explicação, mesmo após orientação verbal para guardá-lo.',
      'Foi solicitada a guarda do aparelho celular conforme o regimento escolar após reincidência de uso durante a realização das tarefas.',
    ],
  },
  {
    id: 'evasao_sala',
    label: 'Evasão de sala',
    matchKeywords: ['saída de sala', 'saida de sala', 'evasão', 'evasao', 'ausentou', 'sem autorização'],
    fallbackOcorrencia: 'Saída de sala sem autorização prévia',
    suggestedMedidaKeywords: ['gestão', 'coordenação', 'conversa'],
    basePhrases: [
      'Estudante ausentou-se da sala de aula sem solicitar autorização ao(à) docente, não retornando no tempo previsto para a atividade.',
      'Verificou-se que o(a) estudante saiu da aula sem permissão docente, sendo comunicada a equipe gestora para acompanhamento.',
    ],
  },
  {
    id: 'desrespeito_verbal',
    label: 'Desrespeito verbal',
    matchKeywords: ['desrespeito', 'verbal', 'ofensa', 'xingamento', 'professor'],
    fallbackOcorrencia: 'Desrespeito verbal com colega ou servidor',
    suggestedMedidaKeywords: ['advertência', 'conversa', 'família', 'gestão'],
    basePhrases: [
      'Estudante dirigiu palavras desrespeitosas durante a aula ao ser orientado(a) quanto ao cumprimento das regras de convivência.',
      'Houve manifestação verbal inadequada em sala de aula; o(a) docente interveio com orientação educativa e registrou o ocorrido para acompanhamento.',
    ],
  },
  {
    id: 'dano_patrimonio',
    label: 'Dano ao patrimônio',
    matchKeywords: ['patrimônio', 'patrimonio', 'pichação', 'pichacao', 'dano', 'quebra'],
    fallbackOcorrencia: 'Dano ao patrimônio escolar / pichação',
    suggestedMedidaKeywords: ['coordenação', 'gestão', 'família', 'termo'],
    basePhrases: [
      'Foi constatado dano intencional ao mobiliário/equipamento da sala de aula, sendo registrado o fato para ciência da gestão e dos responsáveis.',
      'Estudante danificou material/patrimônio da unidade escolar durante o período de aula, sendo orientado(a) sobre a preservação do espaço coletivo.',
    ],
  },
  {
    id: 'nao_realizacao',
    label: 'Recusa de atividades',
    matchKeywords: ['não realização', 'nao realizacao', 'atividade', 'indisciplina leve', 'dispers'],
    fallbackOcorrencia: 'Não realização das atividades propostas',
    suggestedMedidaKeywords: ['conversa', 'assento', 'advertência'],
    basePhrases: [
      'Estudante recusou-se a realizar as atividades propostas em aula, mesmo após mediação individual e oferta de apoio pedagógico.',
      'Observou-se dispersão persistente e não entrega das atividades da aula, impactando o acompanhamento pedagógico da turma.',
    ],
  },
];

export const MEDIATION_QUICK_PHRASES: string[] = [
  'Realizada escuta ativa e conversa restaurativa com o(a) estudante, reforçando os combinados de convivência e respeito mútuo.',
  'Responsável legal contactado(a) e orientado(a) sobre os fatos registrados; pactuado acompanhamento conjunto com o(a) Professor(a) Tutor(a) PEI.',
  'Estudante reconheceu o ocorrido, comprometeu-se com a mudança de postura em sala e assinou encaminhamento pedagógico junto ao PAAC.',
  'Encaminhado plano de acompanhamento semanal de convivência com devolutiva prevista aos docentes da turma e à família.',
];

/**
 * Localiza a melhor opção correspondente no catálogo de ocorrências da escola para um chip rápido.
 */
export function matchCatalogOptionForChip(
  chip: QuickTypificationChip,
  catalogOptions: string[]
): string {
  const norm = (s: string) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

  const found = catalogOptions.find(opt => {
    const nOpt = norm(opt);
    return chip.matchKeywords.some(k => nOpt.includes(norm(k)));
  });

  return found || chip.fallbackOcorrencia;
}

/**
 * Hook nativo de Ditado por Voz (Web Speech API — pt-BR, 100% local no navegador).
 * Permite ditar em qualquer campo identificado por `fieldKey` sem depender de API externa.
 */
export function useVoiceDictation() {
  const [activeField, setActiveField] = useState<string | null>(null);
  const [isRequestingPermission, setIsRequestingPermission] = useState<boolean>(false);
  const [interimText, setInterimText] = useState<string>('');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const recognitionRef = useRef<any>(null);
  const onAppendRef = useRef<((transcript: string) => void) | null>(null);
  const activeFieldRef = useRef<string | null>(null);
  const errorTimerRef = useRef<number | null>(null);

  const isSupported =
    typeof window !== 'undefined' &&
    Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

  const setTimedError = (msg: string, durationMs = 9500) => {
    if (errorTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    setVoiceError(msg);
    if (typeof window !== 'undefined') {
      errorTimerRef.current = window.setTimeout(() => {
        setVoiceError(null);
        errorTimerRef.current = null;
      }, durationMs);
    }
  };

  const clearVoiceError = () => {
    if (errorTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    setVoiceError(null);
  };

  const stopDictation = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.stop();
      } catch {
        // Ignora erro caso já tenha finalizado
      }
      recognitionRef.current = null;
    }
    activeFieldRef.current = null;
    setActiveField(null);
    setIsRequestingPermission(false);
    setInterimText('');
  };

  useEffect(() => {
    return () => {
      if (errorTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(errorTimerRef.current);
      }
      stopDictation();
    };
  }, []);

  const ensureMicrophoneAuthorization = async (): Promise<{ ok: boolean; errorMessage?: string }> => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return { ok: false, errorMessage: 'Ambiente sem suporte a microfone.' };
    }

    if (window.isSecureContext === false) {
      return {
        ok: false,
        errorMessage:
          'O navegador bloqueia o microfone fora de HTTPS. Acesse o sistema em conexão segura (HTTPS) para ditar.',
      };
    }

    const inIframe = (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

    // Verifica estado atual de permissão quando disponível (evita chamada assíncrona desnecessária se já liberado)
    let permissionState: PermissionState | 'unknown' = 'unknown';
    try {
      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        permissionState = status.state;
      }
    } catch {
      permissionState = 'unknown';
    }

    if (permissionState === 'granted') {
      return { ok: true };
    }

    // Solicita explicitamente via getUserMedia para forçar o alerta nativo de autorização do navegador
    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
      try {
        setIsRequestingPermission(true);
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        // Libera imediatamente o hardware para o SpeechRecognition assumir o áudio sem conflito
        stream.getTracks().forEach(track => {
          try {
            track.stop();
          } catch {
            // noop
          }
        });
        setIsRequestingPermission(false);
        return { ok: true };
      } catch (err: any) {
        setIsRequestingPermission(false);
        const errName = String(err?.name || '');
        if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
          return {
            ok: false,
            errorMessage:
              'Nenhum microfone conectado foi detectado neste computador/celular. Conecte um microfone e tente novamente.',
          };
        }
        if (errName === 'NotReadableError' || errName === 'TrackStartError') {
          return {
            ok: false,
            errorMessage:
              'O microfone está sendo utilizado por outro aplicativo no momento. Feche o outro app e tente novamente.',
          };
        }
        if (inIframe) {
          return {
            ok: false,
            errorMessage:
              'Permissão do microfone bloqueada pelo navegador ou pela janela incorporada. Clique no ícone de cadeado/microfone na barra de endereço para liberar ou abra o aplicativo em uma nova aba.',
          };
        }
        return {
          ok: false,
          errorMessage:
            'Permissão do microfone negada ou bloqueada. Clique no ícone de cadeado/microfone na barra de endereço do navegador, permita o uso do microfone e clique novamente em "Ditar Relato".',
        };
      }
    }

    // Caso mediaDevices não exista mas SpeechRecognition sim, deixa o motor tentar iniciar
    return { ok: true };
  };

  const toggleDictation = async (fieldKey: string, onAppendText: (spokenText: string) => void) => {
    clearVoiceError();

    if (!isSupported) {
      setTimedError(
        'Ditado por voz não disponível neste navegador. Use Google Chrome ou Microsoft Edge atualizado.'
      );
      return;
    }

    if (activeFieldRef.current === fieldKey) {
      stopDictation();
      return;
    }

    // Se havia outro campo ditando, encerra antes de iniciar o novo
    if (recognitionRef.current) {
      stopDictation();
    }

    const authCheck = await ensureMicrophoneAuthorization();
    if (!authCheck.ok) {
      setTimedError(
        authCheck.errorMessage ||
          'Permissão do microfone negada. Libere o microfone nas configurações do navegador.'
      );
      return;
    }

    try {
      const SpeechRecognitionCtor =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      const recognition = new SpeechRecognitionCtor();
      recognition.lang = 'pt-BR';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      onAppendRef.current = onAppendText;
      activeFieldRef.current = fieldKey;
      recognitionRef.current = recognition;
      setActiveField(fieldKey);
      setInterimText('');

      recognition.onresult = (event: any) => {
        let finalTranscript = '';
        let liveInterim = '';

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result?.[0]?.transcript || '';
          if (result.isFinal) {
            finalTranscript += text + ' ';
          } else {
            liveInterim += text;
          }
        }

        setInterimText(liveInterim.trim());

        const cleanFinal = finalTranscript.trim();
        if (cleanFinal && onAppendRef.current) {
          onAppendRef.current(cleanFinal);
        }
      };

      recognition.onerror = (event: any) => {
        const code = event?.error || '';
        const inIframe = (() => {
          try {
            return window.self !== window.top;
          } catch {
            return true;
          }
        })();

        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setTimedError(
            inIframe
              ? 'Microfone bloqueado nesta janela. Libere o microfone no ícone de cadeado da barra de endereço ou abra o aplicativo em uma aba própria.'
              : 'Permissão do microfone negada. Clique no ícone de cadeado/microfone ao lado do endereço do site e selecione "Permitir".'
          );
        } else if (code === 'audio-capture') {
          setTimedError('Nenhum microfone ativo foi encontrado. Verifique o dispositivo de áudio.');
        } else if (code === 'network') {
          setTimedError('O serviço de reconhecimento de voz do navegador precisa de conexão com a internet no Chrome/Edge.');
        } else if (code === 'no-speech') {
          setTimedError('Nenhuma fala detectada. Fale próximo ao microfone e tente novamente.');
        } else if (code !== 'aborted') {
          setTimedError('Não foi possível capturar o áudio. Verifique o microfone do dispositivo.');
        }
        stopDictation();
      };

      recognition.onend = () => {
        if (activeFieldRef.current === fieldKey) {
          activeFieldRef.current = null;
          recognitionRef.current = null;
          setActiveField(null);
          setInterimText('');
        }
      };

      recognition.start();
    } catch {
      setTimedError('Falha ao iniciar o microfone neste dispositivo.');
      stopDictation();
    }
  };

  return {
    isSupported,
    activeField,
    isRequestingPermission,
    interimText,
    voiceError,
    clearVoiceError,
    toggleDictation,
    stopDictation,
  };
}

/**
 * Append limpo de texto ditado ou frase-base preservando pontuação e espaçamento.
 */
export function appendSpokenOrTemplateText(current: string, addition: string): string {
  const base = (current || '').trimEnd();
  const extra = (addition || '').trim();
  if (!extra) return current || '';
  if (!base) {
    return extra.charAt(0).toUpperCase() + extra.slice(1);
  }
  const needsSpace = !base.endsWith('\n');
  return `${base}${needsSpace ? ' ' : ''}${extra}`;
}

/**
 * Converte data de ocorrência (DD/MM/YYYY ou YYYY-MM-DD) para YYYY-MM-DD.
 */
export function normalizeOccurrenceDateIso(raw?: string): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (/^\d{2}\/\d{2}\/\d{4}/.test(trimmed)) {
    const [d, m, y] = trimmed.slice(0, 10).split('/');
    return `${y}-${m}-${d}`;
  }
  return normalizeCalendarDate(trimmed);
}

/**
 * Identifica o bimestre de uma data usando o Calendário Escolar oficial (com fallback por trimestre/bimestre escolar).
 */
export function resolveBimesterInfoForDate(
  dateRaw?: string,
  calendar?: SchoolCalendarConfig | null
): { id: string; name: string } {
  const iso = normalizeOccurrenceDateIso(dateRaw) || getLocalTodayISO();
  const official = getBimesterForDate(iso, calendar);
  if (official) {
    return { id: official.id, name: official.name };
  }

  // Fallback determinístico por mês quando a data está em ano/período sem bimestre cadastrado
  const month = Number(iso.slice(5, 7)) || new Date().getMonth() + 1;
  const year = iso.slice(0, 4) || String(new Date().getFullYear());
  if (month <= 4) return { id: `${year}-1bim`, name: '1º Bimestre' };
  if (month <= 6) return { id: `${year}-2bim`, name: '2º Bimestre' };
  if (month <= 9) return { id: `${year}-3bim`, name: '3º Bimestre' };
  return { id: `${year}-4bim`, name: '4º Bimestre' };
}

export interface StudentBimesterRecurrenceInfo {
  studentName: string;
  bimesterId: string;
  bimesterName: string;
  countInBimester: number;
  isRecurrent: boolean; // >= 3 ocorrências no mesmo bimestre
  recordsInBimester: OcorrenciaRecord[];
}

function normStudentKey(name?: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Avalia se um estudante acumulou 3 ou mais ocorrências no mesmo bimestre.
 * Se `referenceDateRaw` não for informada, avalia o bimestre da ocorrência mais recente (ou o bimestre atual)
 * e também verifica se algum bimestre atingiu >= 3 registros.
 */
export function evaluateStudentBimesterRecurrence(params: {
  studentName: string;
  registros: Array<Pick<OcorrenciaRecord, 'id' | 'data' | 'estudante' | 'ocorrencia' | 'aula' | 'turma' | 'professor' | 'medida' | 'auxilio' | 'status' | 'descricao' | 'mediacao'>>;
  calendar?: SchoolCalendarConfig | null;
  referenceDateRaw?: string;
}): StudentBimesterRecurrenceInfo {
  const { studentName, registros, calendar, referenceDateRaw } = params;
  const targetKey = normStudentKey(studentName);
  const targetBim = resolveBimesterInfoForDate(referenceDateRaw || getLocalTodayISO(), calendar);

  const studentRecords = (registros || []).filter(r => normStudentKey(r.estudante) === targetKey);
  const inTargetBimester = studentRecords.filter(r => {
    const rBim = resolveBimesterInfoForDate(r.data, calendar);
    return rBim.id === targetBim.id || rBim.name === targetBim.name;
  });

  if (referenceDateRaw) {
    return {
      studentName,
      bimesterId: targetBim.id,
      bimesterName: targetBim.name,
      countInBimester: inTargetBimester.length,
      isRecurrent: inTargetBimester.length >= 3,
      recordsInBimester: inTargetBimester as OcorrenciaRecord[],
    };
  }

  // Quando não fixado a uma data específica, prioriza o bimestre atual se >= 3; senão verifica o maior bimestre do ano
  if (inTargetBimester.length >= 3) {
    return {
      studentName,
      bimesterId: targetBim.id,
      bimesterName: targetBim.name,
      countInBimester: inTargetBimester.length,
      isRecurrent: true,
      recordsInBimester: inTargetBimester as OcorrenciaRecord[],
    };
  }

  const byBim = new Map<string, { id: string; name: string; list: OcorrenciaRecord[] }>();
  studentRecords.forEach(r => {
    const b = resolveBimesterInfoForDate(r.data, calendar);
    const cur = byBim.get(b.name) || { id: b.id, name: b.name, list: [] };
    cur.list.push(r as OcorrenciaRecord);
    byBim.set(b.name, cur);
  });

  let highest = { id: targetBim.id, name: targetBim.name, list: inTargetBimester as OcorrenciaRecord[] };
  byBim.forEach(entry => {
    if (entry.list.length > highest.list.length) {
      highest = entry;
    }
  });

  return {
    studentName,
    bimesterId: highest.id,
    bimesterName: highest.name,
    countInBimester: highest.list.length,
    isRecurrent: highest.list.length >= 3,
    recordsInBimester: highest.list,
  };
}

/**
 * Mapeia todos os estudantes com >= 3 ocorrências no mesmo bimestre para exibição rápida no painel.
 */
export function getBimesterRecurrentStudents(
  registros: OcorrenciaRecord[],
  calendar?: SchoolCalendarConfig | null
): Array<StudentBimesterRecurrenceInfo & { turma: string; tutor?: string }> {
  const byStudentAndBim = new Map<
    string,
    {
      studentName: string;
      turma: string;
      tutor?: string;
      bimesterId: string;
      bimesterName: string;
      records: OcorrenciaRecord[];
    }
  >();

  (registros || []).forEach(r => {
    if (!r.estudante) return;
    const bim = resolveBimesterInfoForDate(r.data, calendar);
    const key = `${normStudentKey(r.estudante)}::${bim.name}`;
    const existing = byStudentAndBim.get(key) || {
      studentName: r.estudante,
      turma: r.turma || '',
      tutor: r.tutor,
      bimesterId: bim.id,
      bimesterName: bim.name,
      records: [],
    };
    existing.records.push(r);
    if (!existing.turma && r.turma) existing.turma = r.turma;
    if (!existing.tutor && r.tutor) existing.tutor = r.tutor;
    byStudentAndBim.set(key, existing);
  });

  const bestPerStudent = new Map<string, StudentBimesterRecurrenceInfo & { turma: string; tutor?: string }>();
  byStudentAndBim.forEach(entry => {
    if (entry.records.length < 3) return;
    const sKey = normStudentKey(entry.studentName);
    const prev = bestPerStudent.get(sKey);
    if (!prev || entry.records.length > prev.countInBimester) {
      bestPerStudent.set(sKey, {
        studentName: entry.studentName,
        turma: entry.turma,
        tutor: entry.tutor,
        bimesterId: entry.bimesterId,
        bimesterName: entry.bimesterName,
        countInBimester: entry.records.length,
        isRecurrent: true,
        recordsInBimester: entry.records,
      });
    }
  });

  return Array.from(bestPerStudent.values()).sort((a, b) => b.countInBimester - a.countInBimester);
}

/**
 * Normaliza rótulos de aula/período para ordenação cronológica limpa no Painel Analítico de Convivência.
 */
export function normalizePeriodLabel(rawAula?: string): { label: string; sortOrder: number } {
  const clean = String(rawAula || '').trim();
  if (!clean) return { label: 'Não informado', sortOrder: 999 };

  const numMatch = clean.match(/(\d+)\s*[ªaº]?\s*aula/i);
  if (numMatch) {
    const n = Number(numMatch[1]);
    return { label: `${n}ª Aula`, sortOrder: n * 10 };
  }

  const lower = clean.toLowerCase();
  if (lower.includes('intervalo') || lower.includes('recreio')) {
    return { label: 'Intervalo / Recreio', sortOrder: 35 };
  }
  if (lower.includes('almoço') || lower.includes('almoco')) {
    return { label: 'Almoço / Intermediário', sortOrder: 65 };
  }
  if (lower.includes('tutoria')) {
    return { label: 'Tutoria PEI', sortOrder: 95 };
  }
  if (lower.includes('entrada') || lower.includes('saída') || lower.includes('saida')) {
    return { label: clean, sortOrder: 105 };
  }

  return { label: clean, sortOrder: 200 };
}

function sanitizeFileSlug(text: string): string {
  return String(text || 'estudante')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
}

function formatDateBr(raw?: string): string {
  return sharedFormatDateBr(raw, true);
}

/**
 * 3) GERADOR OFICIAL DE PDF: "Ata de Mediação Escolar e Termo de Ciência / Compromisso"
 * Monta automaticamente cabeçalho da escola, dados do estudante (nome, RA, turma), data/horário,
 * participantes presentes, relato objetivo dos fatos, combinados/encaminhamentos pedagógicos acordados
 * e campos formais de assinatura (Responsável Legal, Estudante, Professor/PAAC e Direção).
 */
export function generateMediationMinutesPdf(params: {
  school?: School | null;
  studentName: string;
  studentClass?: string;
  student?: Student | null;
  meetingDate?: string;
  meetingTime?: string;
  meetingLocation?: string;
  participants?: string;
  factualSummary: string;
  commitments: string;
  mediatorName?: string;
  relatedOccurrences?: OcorrenciaRecord[];
  tratativaRecord?: TratativaFamilia;
  currentUser?: { name?: string; role?: string } | UserSession | null;
}): void {
  const {
    school,
    studentName,
    studentClass,
    student,
    meetingDate,
    meetingTime,
    meetingLocation,
    participants,
    factualSummary,
    commitments,
    mediatorName,
    relatedOccurrences = [],
    tratativaRecord,
    currentUser,
  } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 16;
  const maxWidth = pageWidth - margin * 2;

  const now = new Date();
  const dateBr = formatDateBr(meetingDate || tratativaRecord?.data || getLocalTodayISO());
  const timeStr =
    (meetingTime || tratativaRecord?.horario || '').trim() ||
    `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const locationStr = (meetingLocation || 'Sala de Mediação / Coordenação Escolar').trim();

  const finalName = student?.name || studentName;
  const finalRa = student?.ra || 'Não informado';
  const finalClass = student?.className || studentClass || 'Não informada';
  const finalGuardian = student?.guardianName || 'Responsável Legal';
  const finalTutor = student?.tutor || 'Não atribuído';
  const finalMediator = (mediatorName || tratativaRecord?.mediador || currentUser?.name || 'PAAC / Gestão Escolar').trim();

  const participantsText =
    (participants || tratativaRecord?.participantes || '').trim() ||
    `${finalGuardian} (Responsável Legal); ${finalName} (Estudante); ${finalMediator} (PAAC / Gestão Escolar).`;

  const ensureSpace = (neededMm: number, currentY: number): number => {
    if (currentY + neededMm <= pageHeight - 16) return currentY;
    doc.addPage();
    return 18;
  };

  // Cabeçalho Institucional da Escola
  doc.setFillColor(30, 41, 59);
  doc.rect(0, 0, pageWidth, 25, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text((school?.name || 'UNIDADE ESCOLAR').toUpperCase(), pageWidth / 2, 9.5, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  const subParts = [
    school?.network || 'Rede Pública de Ensino',
    school?.codeCie ? `CIE: ${school.codeCie}` : '',
    school?.city || '',
  ].filter(Boolean);
  doc.text(subParts.join(' • '), pageWidth / 2, 15.5, { align: 'center' });

  if (school?.address || school?.phone) {
    doc.setFontSize(7.5);
    doc.text(
      [school?.address, school?.phone ? `Tel: ${school.phone}` : ''].filter(Boolean).join(' • '),
      pageWidth / 2,
      21,
      { align: 'center' }
    );
  }

  // Título do Documento
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('ATA DE MEDIAÇÃO ESCOLAR E TERMO DE CIÊNCIA / COMPROMISSO', pageWidth / 2, 34, {
    align: 'center',
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Registro Oficial de Convivência Escolar, Mediação Restaurativa e Acompanhamento Familiar`,
    pageWidth / 2,
    39.5,
    { align: 'center' }
  );

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.4);
  doc.line(margin, 43, pageWidth - margin, 43);

  let y = 48;

  // Bloco 1: Identificação do Estudante e da Reunião
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, maxWidth, 30, 2, 2, 'FD');

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.text('1. IDENTIFICAÇÃO DO ESTUDANTE E DADOS DA REUNIÃO', margin + 4, y + 6);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Estudante: ${finalName}`, margin + 4, y + 12.5);
  doc.text(`RA: ${finalRa}`, margin + maxWidth * 0.62, y + 12.5);

  doc.text(`Turma / Série: ${finalClass}`, margin + 4, y + 18);
  doc.text(`Tutor(a) PEI: ${finalTutor}`, margin + maxWidth * 0.62, y + 18);

  doc.text(`Data / Horário: ${dateBr} às ${timeStr}`, margin + 4, y + 23.5);
  doc.text(`Local: ${locationStr.slice(0, 38)}`, margin + maxWidth * 0.48, y + 23.5);

  doc.text(`Responsável Legal: ${finalGuardian}`, margin + 4, y + 28);
  doc.text(`Mediador(a): ${finalMediator.slice(0, 30)}`, margin + maxWidth * 0.48, y + 28);

  y += 35;

  // Bloco 2: Participantes Presentes
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('2. PARTICIPANTES PRESENTES', margin, y);
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(30, 41, 59);
  const partLines = doc.splitTextToSize(participantsText, maxWidth - 6);
  const partBoxH = Math.max(10, partLines.length * 4.5 + 5);
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, maxWidth, partBoxH, 1.5, 1.5, 'FD');
  doc.text(partLines, margin + 3, y + 5.2);
  y += partBoxH + 5;

  // Bloco 3: Relato Objetivo dos Fatos
  y = ensureSpace(28, y);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('3. RELATO OBJETIVO DOS FATOS E CONTEXTO PEDAGÓGICO', margin, y);
  y += 4.5;

  const factsFinal =
    (factualSummary || '').trim() ||
    (relatedOccurrences.length > 0
      ? `Reunião realizada para alinhamento pedagógico e mediação de convivência escolar referente a ${relatedOccurrences.length} registro(s) recentes do(a) estudante na unidade escolar.`
      : 'Reunião realizada para escuta ativa, orientação pedagógica e acompanhamento da convivência escolar do(a) estudante.');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  const factsLines = doc.splitTextToSize(factsFinal, maxWidth - 6);
  const factsBoxH = Math.max(16, factsLines.length * 4.5 + 6);
  y = ensureSpace(factsBoxH + 6, y);
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, maxWidth, factsBoxH, 1.5, 1.5, 'FD');
  doc.text(factsLines, margin + 3, y + 5.2);
  y += factsBoxH + 5;

  // Resumo sintético das ocorrências recentes vinculadas (se houver)
  if (relatedOccurrences.length > 0) {
    y = ensureSpace(24, y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Registros disciplinares recentes considerados nesta mediação (${Math.min(relatedOccurrences.length, 4)} mais recentes):`,
      margin,
      y
    );
    y += 4;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    relatedOccurrences.slice(0, 4).forEach(occ => {
      const lineText = `• ${formatDateBr(occ.data)} (${occ.aula || 'Aula'}) — ${occ.ocorrencia} | Medida: ${occ.medida || 'Orientação'} (Docente: ${occ.professor || 'N/I'})`;
      const wrapped = doc.splitTextToSize(lineText, maxWidth - 4);
      y = ensureSpace(wrapped.length * 4 + 2, y);
      doc.text(wrapped, margin + 2, y);
      y += wrapped.length * 3.9 + 1;
    });
    y += 3;
  }

  // Bloco 4: Combinados e Encaminhamentos Pedagógicos Acordados
  y = ensureSpace(30, y);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('4. COMBINADOS E ENCAMINHAMENTOS PEDAGÓGICOS ACORDADOS', margin, y);
  y += 4.5;

  const commitmentsFinal =
    (commitments || tratativaRecord?.tratativa || '').trim() ||
    'Pactuado o cumprimento dos combinados de convivência escolar, acompanhamento sistemático pela equipe gestora/PAAC e parceria contínua entre família e escola.';

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  const commLines = doc.splitTextToSize(commitmentsFinal, maxWidth - 6);
  const commBoxH = Math.max(20, commLines.length * 4.5 + 6);
  y = ensureSpace(commBoxH + 8, y);
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(148, 163, 184);
  doc.roundedRect(margin, y, maxWidth, commBoxH, 1.5, 1.5, 'FD');
  doc.text(commLines, margin + 3, y + 5.2);
  y += commBoxH + 6;

  // Cláusula de Ciência e Compromisso
  y = ensureSpace(58, y);
  doc.setFillColor(255, 251, 235);
  doc.setDrawColor(245, 158, 11);
  const clauseText =
    'TERMO DE CIÊNCIA E COMPROMISSO: Declaramos ter tomado ciência integral dos fatos relatados e dos combinados pedagógicos estabelecidos nesta ata, assumindo o compromisso mútuo de acompanhamento do desenvolvimento escolar, da assiduidade e da convivência respeitosa no ambiente educacional.';
  const clauseLines = doc.splitTextToSize(clauseText, maxWidth - 8);
  const clauseH = clauseLines.length * 4.2 + 6;
  doc.roundedRect(margin, y, maxWidth, clauseH, 1.5, 1.5, 'FD');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(120, 53, 15);
  doc.text(clauseLines, margin + 4, y + 5);
  y += clauseH + 7;

  // Local e Data
  doc.setTextColor(51, 65, 85);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const cityPrefix = school?.city ? `${school.city}, ` : '';
  doc.text(`${cityPrefix}${dateBr}.`, pageWidth - margin, y, { align: 'right' });
  y += 14;

  // Bloco 5: Campos Formais de Assinatura (4 assinaturas em 2x2)
  y = ensureSpace(38, y);
  const colW = (maxWidth - 14) / 2;
  const leftX = margin;
  const rightX = margin + colW + 14;

  const drawSignatureSlot = (x: number, lineY: number, title: string, subtitle: string) => {
    doc.setDrawColor(71, 85, 105);
    doc.setLineWidth(0.35);
    doc.line(x, lineY, x + colW, lineY);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(15, 23, 42);
    doc.text(title, x + colW / 2, lineY + 4.2, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(subtitle.slice(0, 42), x + colW / 2, lineY + 8, { align: 'center' });
  };

  drawSignatureSlot(leftX, y, 'Responsável Legal', `${finalGuardian} • RG/CPF: __________________`);
  drawSignatureSlot(rightX, y, 'Estudante', `${finalName} (${finalClass})`);

  y += 20;
  drawSignatureSlot(leftX, y, 'Professor(a) / PAAC (Mediador)', finalMediator);
  drawSignatureSlot(rightX, y, 'Direção Escolar / Coordenação', school?.name || 'Unidade Escolar');

  // Rodapé discreto
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `Documento gerado oficialmente pelo Livro de Ocorrências e Mediação Escolar • ${dateBr} às ${timeStr}`,
    pageWidth / 2,
    pageHeight - 8,
    { align: 'center' }
  );

  doc.save(
    `ata_mediacao_termo_${sanitizeFileSlug(finalName)}_${new Date().toISOString().slice(0, 10)}.pdf`
  );
}
