import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X,
  CheckCircle2,
  ExternalLink,
  MessageSquare,
  Users,
  Copy,
  Check,
  Phone,
  PhoneOff,
  ChevronRight,
  ChevronLeft,
  ShieldCheck,
  Sparkles,
  SlidersHorizontal,
  AlertTriangle,
} from 'lucide-react';
import { ParentAlert, Student, UserSession } from '../types';
import { getStudentPhones } from '../utils/phoneUtils';
import { storageService } from '../data/storageService';
import { registrarAuditoria } from '../lib/auditService';
import { publishSchoolNotification } from '../lib/notificationService';

interface BulkWhatsAppModalProps {
  isOpen: boolean;
  onClose: () => void;
  alerts: ParentAlert[];
  students?: Student[];
  currentUser?: UserSession;
  onMarkAsDelivered: (alertId: string, renderedMessage?: string) => Promise<void>;
  onFlagInvalidPhone?: (alert: ParentAlert) => Promise<void> | void;
}

interface TemplatePreset {
  id: string;
  label: string;
  description: string;
  body: string;
}

const TEMPLATE_VARIABLES = [
  { token: '{nome_aluno}', label: 'Nome do Aluno' },
  { token: '{turma}', label: 'Turma' },
  { token: '{faltas_seguidas}', label: 'Faltas Seguidas' },
  { token: '{taxa_frequencia}', label: 'Taxa de Frequência' },
  { token: '{nome_responsavel}', label: 'Responsável' },
];

const MESSAGE_PRESETS: TemplatePreset[] = [
  {
    id: 'auto',
    label: 'Automático (por faltas)',
    description: 'Adapta automaticamente entre aviso preventivo e urgente conforme faltas seguidas',
    body: '',
  },
  {
    id: 'preventivo',
    label: 'Acolhimento Preventivo',
    description: 'Ideal para 1ª ou 2ª falta injustificada',
    body: 'Prezado(a) {nome_responsavel}, aqui é da {escola}. Notamos que o(a) estudante {nome_aluno} ({turma}) registrou {faltas_seguidas} falta(s) seguida(s) (taxa atual de frequência: {taxa_frequencia}). Está tudo bem com a família? Pedimos a gentileza de nos retornar para justificativa e apoio pedagógico.',
  },
  {
    id: 'urgente_busca_ativa',
    label: 'Urgente — Busca Ativa (3+ faltas)',
    description: 'Para estudantes com 3 ou mais faltas consecutivas ou frequência crítica',
    body: 'URGENTE — Prezado(a) {nome_responsavel}, a {escola} comunica que {nome_aluno} ({turma}) acumulou {faltas_seguidas} faltas seguidas, estando com frequência atual de {taxa_frequencia}. Solicitamos contato imediato com a Coordenação/PAAC para regularização e prevenção de encaminhamento ao Conselho Tutelar.',
  },
  {
    id: 'convocacao',
    label: 'Convocação Presencial',
    description: 'Solicita agendamento de reunião presencial com a gestão',
    body: 'Prezado(a) {nome_responsavel}, a equipe de Busca Ativa da {escola} solicita seu comparecimento presencial para tratarmos da frequência escolar de {nome_aluno} ({turma} — {faltas_seguidas} falta(s) seguida(s), frequência de {taxa_frequencia}). Favor responder esta mensagem para confirmarmos o melhor horário.',
  },
];

function applyMessageVariables(
  template: string,
  ctx: {
    studentName: string;
    className: string;
    consecutiveAbsences: number;
    attendanceRate: number;
    guardianName: string;
    schoolName: string;
  }
): string {
  const todayBr = new Date().toLocaleDateString('pt-BR');
  return template
    .replace(/\{nome_aluno\}/gi, ctx.studentName)
    .replace(/\{turma\}/gi, ctx.className)
    .replace(/\{faltas_seguidas\}/gi, String(ctx.consecutiveAbsences))
    .replace(/\{taxa_frequencia\}/gi, `${Math.round(ctx.attendanceRate)}%`)
    .replace(/\{nome_responsavel\}/gi, ctx.guardianName)
    .replace(/\{escola\}/gi, ctx.schoolName)
    .replace(/\{data\}/gi, todayBr);
}

export const BulkWhatsAppModal: React.FC<BulkWhatsAppModalProps> = ({
  isOpen,
  onClose,
  alerts,
  students = [],
  currentUser,
  onMarkAsDelivered,
  onFlagInvalidPhone,
}) => {
  const whatsappAlerts = useMemo(
    () => alerts.filter(a => a.channel === 'whatsapp'),
    [alerts]
  );

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [selectedPhoneIdx, setSelectedPhoneIdx] = useState<number>(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [autoAdvance, setAutoAdvance] = useState<boolean>(true);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('auto');
  const [customTemplate, setCustomTemplate] = useState<string>(MESSAGE_PRESETS[1].body);
  const [showTemplateEditor, setShowTemplateEditor] = useState<boolean>(false);
  const [processingAction, setProcessingAction] = useState<boolean>(false);
  const [queueToast, setQueueToast] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);

  const [sendLogs, setSendLogs] = useState<
    Record<string, { status: 'pending' | 'success' | 'invalid_phone'; msg?: string; time?: string }>
  >({});

  const wasOpenRef = useRef<boolean>(false);
  const templateTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setSelectedIds(whatsappAlerts.map(a => a.id));
      setCurrentIndex(0);
      setSelectedPhoneIdx(0);
      setSendLogs({});
      setQueueToast(null);
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, whatsappAlerts]);

  useEffect(() => {
    setSelectedPhoneIdx(0);
  }, [currentIndex]);

  const studentLookup = useMemo(() => {
    const map = new Map<string, Student>();
    const source = students.length > 0 ? students : storageService.getStudents();
    for (const s of source) {
      map.set(s.id, s);
    }
    return map;
  }, [students, isOpen]);

  if (!isOpen) return null;

  const activeSchool = storageService.getActiveSchool();
  const activeSchoolName = activeSchool?.name || 'Unidade Escolar';
  const targetAlerts = whatsappAlerts.filter(a => selectedIds.includes(a.id));
  const safeIndex = Math.min(currentIndex, Math.max(0, targetAlerts.length - 1));
  const currentAlert = targetAlerts[safeIndex] || targetAlerts[0];

  const getStudentContext = (alert: ParentAlert) => {
    const stu = studentLookup.get(alert.studentId) || storageService.getStudentById(alert.studentId);
    const consecutiveAbsences =
      stu?.consecutiveAbsences ??
      (alert.triggerReason === 'mais_de_3_conselho_tutelar'
        ? 4
        : alert.triggerReason === '3_faltas_consecutivas'
        ? 3
        : alert.triggerReason === '2_faltas_consecutivas'
        ? 2
        : 1);
    const attendanceRate = stu?.attendanceRate ?? 85;
    return {
      student: stu,
      studentName: alert.studentName || stu?.name || 'Estudante',
      className: alert.className || stu?.className || '',
      consecutiveAbsences,
      attendanceRate,
      guardianName: alert.guardianName || stu?.guardianName || 'Responsável',
      guardianPhone: alert.guardianPhone || stu?.guardianPhone || '',
      phoneOutdated: Boolean(stu?.phoneOutdated),
    };
  };

  const getRenderedMessage = (alert: ParentAlert): string => {
    const ctx = getStudentContext(alert);
    if (selectedPresetId === 'auto') {
      if (alert.messageContent && alert.messageContent.trim().length > 0) {
        return applyMessageVariables(alert.messageContent, {
          ...ctx,
          schoolName: activeSchoolName,
        });
      }
      const fallbackTemplate =
        ctx.consecutiveAbsences >= 3 ? MESSAGE_PRESETS[2].body : MESSAGE_PRESETS[1].body;
      return applyMessageVariables(fallbackTemplate, {
        ...ctx,
        schoolName: activeSchoolName,
      });
    }

    return applyMessageVariables(customTemplate, {
      ...ctx,
      schoolName: activeSchoolName,
    });
  };

  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    const found = MESSAGE_PRESETS.find(p => p.id === presetId);
    if (found && found.body) {
      setCustomTemplate(found.body);
    }
  };

  const handleInsertVariable = (token: string) => {
    if (selectedPresetId === 'auto') {
      setSelectedPresetId('custom');
    }
    setCustomTemplate(prev => {
      const el = templateTextareaRef.current;
      if (el && typeof el.selectionStart === 'number') {
        const start = el.selectionStart;
        const end = el.selectionEnd ?? start;
        return prev.slice(0, start) + token + prev.slice(end);
      }
      return `${prev}${prev.endsWith(' ') || !prev ? '' : ' '}${token}`;
    });
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    if (selectedIds.length === whatsappAlerts.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(whatsappAlerts.map(a => a.id));
    }
  };

  const handleSelectPendingOnly = () => {
    const pending = whatsappAlerts
      .filter(a => {
        const log = sendLogs[a.id];
        return (
          a.status !== 'entregue' &&
          a.status !== 'lido' &&
          a.status !== 'respondido' &&
          log?.status !== 'success' &&
          log?.status !== 'invalid_phone'
        );
      })
      .map(a => a.id);
    setSelectedIds(pending.length > 0 ? pending : whatsappAlerts.map(a => a.id));
    setCurrentIndex(0);
  };

  const handleSelectCriticalOnly = () => {
    const critical = whatsappAlerts
      .filter(a => {
        const ctx = getStudentContext(a);
        return a.triggerReason === '3_faltas_consecutivas' || ctx.consecutiveAbsences >= 3;
      })
      .map(a => a.id);
    setSelectedIds(critical.length > 0 ? critical : whatsappAlerts.map(a => a.id));
    setCurrentIndex(0);
  };

  const getWaLink = (alert: ParentAlert, renderedMessage: string, phoneIndex = 0) => {
    const phones = getStudentPhones(alert.guardianPhone, renderedMessage);
    if (phones.length > 0 && phones[phoneIndex]) {
      return phones[phoneIndex].whatsAppUrl;
    }
    const rawPhone = (alert.guardianPhone || '').replace(/\D/g, '');
    const cleanPhone = rawPhone.startsWith('55') ? rawPhone : `55${rawPhone}`;
    return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(renderedMessage)}`;
  };

  const advanceToNextPending = (justProcessedId: string) => {
    if (!autoAdvance) return;
    // Busca próximo item não processado após o índice atual
    for (let i = safeIndex + 1; i < targetAlerts.length; i++) {
      const candidate = targetAlerts[i];
      if (candidate.id === justProcessedId) continue;
      const log = sendLogs[candidate.id];
      if (log?.status !== 'success' && log?.status !== 'invalid_phone') {
        setCurrentIndex(i);
        return;
      }
    }
    if (safeIndex < targetAlerts.length - 1) {
      setCurrentIndex(safeIndex + 1);
    }
  };

  const handleOpenWhatsAppAndLog = async (alert: ParentAlert) => {
    if (processingAction) return;
    setProcessingAction(true);
    try {
      const renderedMessage = getRenderedMessage(alert);
      const url = getWaLink(alert, renderedMessage, selectedPhoneIdx);

      // Abre apenas UMA conversa por vez (anti-bloqueio e compatível com iframe)
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.click();

      const timeStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      setSendLogs(prev => ({
        ...prev,
        [alert.id]: {
          status: 'success',
          msg: 'WhatsApp aberto e registrado na linha do tempo',
          time: timeStr,
        },
      }));

      await onMarkAsDelivered(alert.id, renderedMessage);

      void registrarAuditoria(
        'DISPAROU_WHATSAPP_FILA_GUIADA',
        'busca_ativa',
        alert.studentId,
        `Envio guiado WhatsApp registrado para ${alert.studentName} (${alert.className}) — responsável ${alert.guardianName}.`
      );

      setQueueToast({
        tone: 'success',
        text: `Envio registrado na linha do tempo de ${alert.studentName}.`,
      });
      setTimeout(() => setQueueToast(null), 3500);

      advanceToNextPending(alert.id);
    } finally {
      setProcessingAction(false);
    }
  };

  const handleMarkInvalidPhone = async (alert: ParentAlert) => {
    if (processingAction) return;
    setProcessingAction(true);
    try {
      const nowIso = new Date().toISOString();
      const sId = storageService.getActiveSchoolId();
      const note = `Telefone "${alert.guardianPhone || 'não informado'}" sinalizado como inválido / sem WhatsApp na Fila Guiada por ${
        currentUser?.name || 'AOE / PAAC'
      } em ${new Date().toLocaleDateString('pt-BR')}.`;

      // 1. Marca o telefone como desatualizado na ficha do estudante
      storageService.updateStudent(
        alert.studentId,
        {
          phoneOutdated: true,
          phoneOutdatedAt: nowIso,
          phoneOutdatedNote: note,
        },
        sId
      );

      // 2. Cria alerta discreto para Secretaria / AOE solicitar atualização cadastral
      await publishSchoolNotification({
        schoolId: sId,
        category: 'busca_ativa',
        priority: 'media',
        title: `Atualização cadastral necessária: ${alert.studentName}`,
        message: `O telefone de contato do responsável (${alert.guardianName} — ${
          alert.guardianPhone || 'sem número'
        }) na turma ${alert.className} foi sinalizado como inválido ou sem WhatsApp. Solicitar atualização cadastral à família.`,
        createdBy: currentUser?.name || 'Equipe Busca Ativa',
        createdByRole: currentUser?.role,
        targetRoles: ['aoe', 'admin_escola', 'admin', 'gestao_paac'],
        actionModule: 'turmas',
        actionLabel: 'Atualizar Cadastro',
        referenceId: alert.studentId,
      });

      // 3. Registra trilha audit_logs
      void registrarAuditoria(
        'MARCOU_TELEFONE_DESATUALIZADO',
        'busca_ativa',
        alert.studentId,
        `Telefone de ${alert.studentName} (${alert.className}) marcado como inválido/sem WhatsApp e alerta enviado à Secretaria/AOE.`
      );

      const timeStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      setSendLogs(prev => ({
        ...prev,
        [alert.id]: {
          status: 'invalid_phone',
          msg: 'Telefone marcado como desatualizado',
          time: timeStr,
        },
      }));

      if (onFlagInvalidPhone) {
        await onFlagInvalidPhone(alert);
      }

      setQueueToast({
        tone: 'warning',
        text: `Telefone de ${alert.studentName} marcado como desatualizado. Secretaria/AOE alertada.`,
      });
      setTimeout(() => setQueueToast(null), 4000);

      advanceToNextPending(alert.id);
    } finally {
      setProcessingAction(false);
    }
  };

  const handleCopyMessage = (alert: ParentAlert) => {
    navigator.clipboard.writeText(getRenderedMessage(alert));
    setCopiedId(alert.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const logValues = Object.values(sendLogs) as Array<{ status: 'success' | 'error' | 'invalid_phone' }>;
  const sentSuccessCount = logValues.filter(l => l.status === 'success').length;
  const invalidPhoneCount = logValues.filter(l => l.status === 'invalid_phone').length;
  const processedCount = sentSuccessCount + invalidPhoneCount;
  const progressPct =
    targetAlerts.length > 0 ? Math.round((processedCount / targetAlerts.length) * 100) : 0;

  const currentCtx = currentAlert ? getStudentContext(currentAlert) : null;
  const currentRenderedMessage = currentAlert ? getRenderedMessage(currentAlert) : '';
  const currentPhones = currentAlert ? getStudentPhones(currentAlert.guardianPhone) : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl max-w-5xl w-full max-h-[94vh] overflow-hidden flex flex-col shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
        {/* Modal Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-emerald-50/80 gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-slate-900 text-base">
                  Fila de Envio Guiado — WhatsApp (Anti-Bloqueio)
                </h3>
                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-200 text-emerald-900">
                  {targetAlerts.length} na fila
                </span>
              </div>
              <p className="text-xs text-slate-600">
                {activeSchoolName} • Disparo sequencial 1-a-1 com variáveis automáticas e atualização cadastral
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Barra de Controles, Modelo e Progresso */}
        <div className="px-5 sm:px-6 py-3 border-b border-slate-200 bg-white space-y-2.5">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                <span>Proteção Anti-Bloqueio: 1 aba por vez</span>
              </span>

              <button
                type="button"
                onClick={() => setShowTemplateEditor(prev => !prev)}
                className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-lg border transition-colors cursor-pointer ${
                  showTemplateEditor
                    ? 'bg-indigo-600 text-white border-indigo-700'
                    : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border-indigo-200'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Modelo &amp; Variáveis</span>
              </button>
            </div>

            <label className="flex items-center gap-1.5 cursor-pointer font-semibold select-none text-xs text-slate-600">
              <input
                type="checkbox"
                checked={autoAdvance}
                onChange={e => setAutoAdvance(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>Avançar automaticamente para o próximo da fila</span>
            </label>
          </div>

          {/* Barra de progresso visual */}
          <div className="flex items-center gap-3">
            <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-600 rounded-full transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <span className="text-[11px] font-bold text-slate-700 whitespace-nowrap">
              {processedCount}/{targetAlerts.length} processados ({progressPct}%)
            </span>
          </div>

          {/* Painel retrátil de seleção/edição de modelo com variáveis dinâmicas */}
          {showTemplateEditor && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5 text-xs animate-in fade-in duration-150">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-slate-700 mr-1">Modelo:</span>
                {MESSAGE_PRESETS.map(preset => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectPreset(preset.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                      selectedPresetId === preset.id
                        ? 'bg-indigo-600 text-white border-indigo-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
                    }`}
                    title={preset.description}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {selectedPresetId !== 'auto' && (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-indigo-500" />
                      Inserir variável:
                    </span>
                    {TEMPLATE_VARIABLES.map(v => (
                      <button
                        key={v.token}
                        type="button"
                        onClick={() => handleInsertVariable(v.token)}
                        className="px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-mono text-[10px] font-bold cursor-pointer"
                        title={`Inserir ${v.label}`}
                      >
                        {v.token}
                      </button>
                    ))}
                  </div>
                  <textarea
                    ref={templateTextareaRef}
                    rows={3}
                    value={customTemplate}
                    onChange={e => setCustomTemplate(e.target.value)}
                    className="w-full p-2.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                    placeholder="Escreva o modelo usando {nome_aluno}, {turma}, {faltas_seguidas}, {taxa_frequencia}, {nome_responsavel}..."
                  />
                </>
              )}
            </div>
          )}
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
          {queueToast && (
            <div
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
                queueToast.tone === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-300 text-amber-950'
              }`}
            >
              <span className="flex items-center gap-2">
                {queueToast.tone === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                )}
                <span>{queueToast.text}</span>
              </span>
              <button
                type="button"
                onClick={() => setQueueToast(null)}
                className="opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {whatsappAlerts.length === 0 ? (
            <div className="text-center py-12 text-slate-500">
              <MessageSquare className="w-12 h-12 mx-auto text-slate-300 mb-3" />
              <p className="font-bold text-slate-700">Nenhum estudante pendente na fila atual</p>
              <p className="text-xs mt-1">
                Gere alertas a partir da chamada diária de ausências ou emita comunicados manuais.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
              {/* Coluna Esquerda: Fila de Estudantes */}
              <div className="md:col-span-5 border border-slate-200 rounded-xl overflow-hidden flex flex-col max-h-[460px] bg-white">
                <div className="bg-slate-50 p-3 border-b border-slate-200 flex items-center justify-between gap-2 text-xs font-bold text-slate-700">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={selectedIds.length === whatsappAlerts.length && whatsappAlerts.length > 0}
                      onChange={handleSelectAll}
                      className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span>Fila ({targetAlerts.length}/{whatsappAlerts.length})</span>
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleSelectPendingOnly}
                      className="text-[10px] text-slate-700 hover:text-slate-900 bg-white border border-slate-200 px-1.5 py-0.5 rounded font-bold cursor-pointer"
                      title="Filtrar apenas pendentes de envio"
                    >
                      Pendentes
                    </button>
                    <button
                      type="button"
                      onClick={handleSelectCriticalOnly}
                      className="text-[10px] text-amber-800 hover:text-amber-900 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded font-bold cursor-pointer"
                      title="Selecionar apenas estudantes com 3+ faltas"
                    >
                      3+ Faltas
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-slate-100 overflow-y-auto flex-1 p-1">
                  {whatsappAlerts.map(alert => {
                    const isSelected = selectedIds.includes(alert.id);
                    const log = sendLogs[alert.id];
                    const ctx = getStudentContext(alert);
                    const isInvalid = log?.status === 'invalid_phone' || ctx.phoneOutdated;
                    const isDelivered =
                      log?.status === 'success' ||
                      alert.status === 'entregue' ||
                      alert.status === 'lido' ||
                      alert.status === 'respondido';
                    const isCurrentlyActive = currentAlert?.id === alert.id;

                    return (
                      <div
                        key={alert.id}
                        className={`p-2.5 rounded-lg flex items-center gap-2.5 text-xs transition-colors cursor-pointer ${
                          isCurrentlyActive
                            ? 'bg-emerald-50/90 border border-emerald-300 shadow-2xs'
                            : 'hover:bg-slate-50'
                        }`}
                        onClick={() => {
                          const indexInTarget = targetAlerts.findIndex(a => a.id === alert.id);
                          if (indexInTarget !== -1) setCurrentIndex(indexInTarget);
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={e => {
                            e.stopPropagation();
                            handleToggleSelect(alert.id);
                          }}
                          className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                        />

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-bold text-slate-800 truncate">{alert.studentName}</span>
                            <span className="text-[10px] text-slate-500 shrink-0">{alert.className}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {ctx.guardianName} • {ctx.consecutiveAbsences}f ({Math.round(ctx.attendanceRate)}%)
                          </div>
                        </div>

                        {isInvalid ? (
                          <span className="shrink-0 text-rose-700 text-[10px] font-bold flex items-center gap-1 bg-rose-100 px-1.5 py-0.5 rounded">
                            <PhoneOff className="w-3 h-3" />
                            <span>Inválido</span>
                          </span>
                        ) : isDelivered ? (
                          <span className="shrink-0 text-emerald-700 text-[10px] font-bold flex items-center gap-1 bg-emerald-100 px-1.5 py-0.5 rounded">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            <span>Enviado</span>
                          </span>
                        ) : (
                          <span className="shrink-0 text-amber-800 text-[10px] font-semibold bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                            Pendente
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Coluna Direita: Cartão Ativo do Estudante 1-a-1 */}
              <div className="md:col-span-7 flex flex-col space-y-4">
                {currentAlert && currentCtx ? (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col flex-1 space-y-3.5">
                    {/* Cabeçalho do Estudante na Fila */}
                    <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[11px] font-extrabold px-2 py-0.5 rounded bg-slate-800 text-white">
                            #{safeIndex + 1} de {targetAlerts.length}
                          </span>
                          <span className="font-bold text-sm text-slate-900">{currentCtx.studentName}</span>
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800">
                            {currentCtx.className}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
                          <span>
                            Responsável: <strong className="text-slate-900">{currentCtx.guardianName}</strong>
                          </span>
                          <span>•</span>
                          <span className="font-semibold text-rose-700">
                            {currentCtx.consecutiveAbsences} falta(s) seguida(s)
                          </span>
                          <span>•</span>
                          <span className="font-semibold text-slate-800">
                            Frequência: {Math.round(currentCtx.attendanceRate)}%
                          </span>
                        </div>
                      </div>

                      {currentCtx.phoneOutdated && (
                        <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-lg bg-rose-100 text-rose-800 border border-rose-200">
                          <PhoneOff className="w-3 h-3" />
                          <span>Tel. desatualizado</span>
                        </span>
                      )}
                    </div>

                    {/* Seleção de Telefone (se houver mais de 1 cadastrado) */}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-[11px] font-bold text-slate-600">Telefone de destino:</span>
                      {currentPhones.length > 0 ? (
                        currentPhones.map((p, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setSelectedPhoneIdx(idx)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold border transition-colors cursor-pointer ${
                              selectedPhoneIdx === idx
                                ? 'bg-emerald-600 text-white border-emerald-700 shadow-2xs'
                                : 'bg-white text-emerald-800 border-slate-300 hover:border-emerald-400'
                            }`}
                          >
                            <Phone className="w-3 h-3" />
                            <span>{p.formatted}</span>
                          </button>
                        ))
                      ) : (
                        <span className="text-rose-700 font-semibold text-[11px] bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                          {currentCtx.guardianPhone || 'Telefone não cadastrado'}
                        </span>
                      )}
                    </div>

                    {/* Preview da Mensagem com Variáveis Preenchidas */}
                    <div className="flex-1 flex flex-col">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                          Mensagem Pronta (Variáveis Preenchidas):
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyMessage(currentAlert)}
                          className="text-emerald-700 hover:text-emerald-800 flex items-center gap-1 font-semibold text-xs cursor-pointer"
                        >
                          {copiedId === currentAlert.id ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedId === currentAlert.id ? 'Copiado!' : 'Copiar Texto'}</span>
                        </button>
                      </div>
                      <div className="bg-white p-3.5 rounded-xl border border-slate-300 text-xs text-slate-800 leading-relaxed overflow-y-auto max-h-[170px] whitespace-pre-line shadow-2xs">
                        {currentRenderedMessage}
                      </div>
                    </div>

                    {/* Dois Botões Claros da Fila Guiada */}
                    <div className="pt-3 border-t border-slate-200 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          disabled={processingAction}
                          onClick={() => handleOpenWhatsAppAndLog(currentAlert)}
                          className="px-4 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold rounded-xl text-xs flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-transform active:scale-98"
                        >
                          <ExternalLink className="w-4 h-4 shrink-0" />
                          <span>Abrir WhatsApp e Registrar Envio</span>
                        </button>

                        <button
                          type="button"
                          disabled={processingAction}
                          onClick={() => handleMarkInvalidPhone(currentAlert)}
                          className="px-4 py-3 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-800 border border-rose-300 font-extrabold rounded-xl text-xs flex items-center justify-center gap-2 cursor-pointer transition-colors"
                          title="Marca telefone como desatualizado na ficha do estudante e alerta Secretaria/AOE"
                        >
                          <PhoneOff className="w-4 h-4 shrink-0" />
                          <span>Número Inválido / Sem WhatsApp</span>
                        </button>
                      </div>

                      {/* Navegação Manual Anterior / Próximo */}
                      <div className="flex items-center justify-between pt-1">
                        <button
                          type="button"
                          disabled={safeIndex === 0}
                          onClick={() => setCurrentIndex(prev => Math.max(0, prev - 1))}
                          className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-bold text-xs disabled:opacity-40 cursor-pointer flex items-center gap-1"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          <span>Anterior</span>
                        </button>
                        <span className="text-[11px] text-slate-500 font-semibold">
                          Estudante {safeIndex + 1} de {targetAlerts.length}
                        </span>
                        <button
                          type="button"
                          disabled={safeIndex >= targetAlerts.length - 1}
                          onClick={() => setCurrentIndex(prev => Math.min(targetAlerts.length - 1, prev + 1))}
                          className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 font-bold text-xs disabled:opacity-40 cursor-pointer flex items-center gap-1"
                        >
                          <span>Pular / Próximo</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="h-full flex items-center justify-center p-6 text-center text-slate-400 text-xs">
                    Selecione ao menos um estudante na fila ao lado para iniciar o disparo guiado.
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 sm:px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 text-slate-600 font-medium">
            <span>
              Enviados: <strong className="text-emerald-700">{sentSuccessCount}</strong>
            </span>
            <span>•</span>
            <span>
              Tel. inválidos sinalizados: <strong className="text-rose-700">{invalidPhoneCount}</strong>
            </span>
            <span>•</span>
            <span>
              Restantes: <strong>{Math.max(0, targetAlerts.length - processedCount)}</strong>
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold rounded-lg cursor-pointer"
          >
            Fechar Fila
          </button>
        </div>
      </div>
    </div>
  );
};
