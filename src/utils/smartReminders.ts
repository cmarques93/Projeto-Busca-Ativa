import {
  BimesterSynthesisSheet,
  PlanningDeadline,
  PlanningDocument,
  School,
  SchoolCalendarConfig,
  SchoolClass,
  SmartReminderItem,
  TimetableWorkspace,
  UserSession,
  isModuleEnabled,
} from '../types';
import { getLocalTodayStr } from './reportCalculator';
import {
  computePlanningCompliance,
  extractTeacherAssignments,
  formatIsoDateBr,
  PLANNING_DOC_TYPE_LABELS,
} from './planningUtils';
import {
  formatBrDateWithWeekday,
  getRelativeDateBadge,
  getUnreadUpcomingSubstitutions,
  isTeacherMatchingUser,
  resolveEffectiveActivityForSubstitution,
} from './substitutionNotifications';
import { doesNameMatchUser, getNotificationUserKey } from '../lib/notificationService';

const SNOOZE_PREFIX = 'eduscope_reminder_snooze_';

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T12:00:00`).getTime();
  const b = new Date(`${toIso}T12:00:00`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 999;
  return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

export function getSnoozedReminderIdsToday(user: UserSession | null): Set<string> {
  if (!user) return new Set();
  const today = getLocalTodayStr();
  const key = `${SNOOZE_PREFIX}${getNotificationUserKey(user)}_${today}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

export function snoozeReminderForToday(user: UserSession, reminderId: string): void {
  const today = getLocalTodayStr();
  const key = `${SNOOZE_PREFIX}${getNotificationUserKey(user)}_${today}`;
  const set = getSnoozedReminderIdsToday(user);
  set.add(reminderId);
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(set)));
  } catch {}
}

export interface ComputeSmartRemindersInput {
  user: UserSession;
  school: School;
  classes: SchoolClass[];
  workspace: TimetableWorkspace;
  calendar?: SchoolCalendarConfig | null;
  planningDeadlines: PlanningDeadline[];
  planningDocuments: PlanningDocument[];
  pendingMediationsCount: number;
  synthesisSheets?: BimesterSynthesisSheet[];
}

/**
 * Gera lembretes inteligentes e acionáveis em tempo real conforme o perfil do usuário:
 * - Lembrança de envio de material (Planejamento: vencendo em até 5 dias, atrasados ou com ajuste solicitado)
 * - Substituições pendentes de ciência e aulas sem roteiro deixado
 * - Ocorrências aguardando mediação da Gestão
 * - Síntese Bimestral / Sala do Futuro pendente de confirmação
 * - Eventos próximos no Calendário Letivo (Conselho de Classe, Reunião Pedagógica, Sábado Letivo)
 */
export function computeSmartReminders(input: ComputeSmartRemindersInput): SmartReminderItem[] {
  const {
    user,
    school,
    classes,
    workspace,
    calendar,
    planningDeadlines,
    planningDocuments,
    pendingMediationsCount,
    synthesisSheets = [],
  } = input;

  if (!user || user.isUniversal || user.role === 'super_admin') return [];

  const today = getLocalTodayStr();
  const isProf = user.role === 'professor';
  const isGestaoOrAdmin =
    user.role === 'gestao_paac' || user.role === 'admin_escola' || user.role === 'admin';

  const reminders: SmartReminderItem[] = [];

  // 1. SUBSTITUIÇÕES PENDENTES DE CIÊNCIA (Professor / Equipe escalada)
  if (isModuleEnabled(school, 'grade_calendario')) {
    const unreadSubs = getUnreadUpcomingSubstitutions(workspace, user);
    if (unreadSubs.length > 0) {
      const next = unreadSubs[0];
      const rel = getRelativeDateBadge(next.date);
      reminders.push({
        id: `rem_sub_unread_${unreadSubs.map(s => s.id).slice(0, 3).join('_')}`,
        category: 'substituicao',
        priority: rel === 'HOJE' || rel === 'AMANHÃ' ? 'alta' : 'media',
        title:
          unreadSubs.length === 1
            ? `Substituição agendada: ${next.className} (${next.discipline})`
            : `Você tem ${unreadSubs.length} substituições aguardando ciência`,
        message: `${formatBrDateWithWeekday(next.date)} · ${next.periodLabel || `${next.periodNumber}ª aula`} · Substituindo ${next.absentTeacherName}. Confirme ciência e confira o roteiro.`,
        dueLabel: rel || formatIsoDateBr(next.date),
        actionModule: 'substituicoes',
        actionSubTab: 'notificacoes',
        actionLabel: 'Ver Substituições',
      });
    }

    // Lembrete para Gestão ou Professor Ausente: substituições de hoje/amanhã ainda sem roteiro de atividade
    const upcomingMissingPlan = (workspace.substitutions || []).filter(s => {
      if (s.status !== 'confirmada') return false;
      const diff = daysBetweenIso(today, s.date);
      if (diff < 0 || diff > 2) return false;
      const act = resolveEffectiveActivityForSubstitution(s, workspace);
      if (act.instructions && act.instructions.trim().length > 0) return false;
      if (isGestaoOrAdmin) return true;
      return isTeacherMatchingUser(s.absentTeacherName, user, workspace);
    });

    if (upcomingMissingPlan.length > 0) {
      const first = upcomingMissingPlan[0];
      reminders.push({
        id: `rem_sub_missing_plan_${today}_${upcomingMissingPlan.length}`,
        category: 'substituicao',
        priority: 'media',
        title: isProf
          ? 'Lembrete: deixe o roteiro de atividade para sua substituição'
          : `${upcomingMissingPlan.length} substituição(ões) próxima(s) sem roteiro de atividade`,
        message: isProf
          ? `${first.className} (${first.discipline}) em ${formatBrDateWithWeekday(first.date)} ainda não possui atividade cadastrada para o professor substituto.`
          : `Ex.: ${first.className} (${first.absentTeacherName} → ${first.substituteTeacherName}) em ${formatIsoDateBr(first.date)}.`,
        dueLabel: getRelativeDateBadge(first.date) || formatIsoDateBr(first.date),
        actionModule: 'substituicoes',
        actionSubTab: 'deixar_atividade',
        actionLabel: isProf ? 'Deixar Roteiro' : 'Ver Escala',
      });
    }
  }

  // 2. LEMBRETE DE ENVIO DE MATERIAL / PLANEJAMENTO PEDAGÓGICO
  if (isModuleEnabled(school, 'planejamento') && (isProf || isGestaoOrAdmin)) {
    const assigns = extractTeacherAssignments(workspace, classes);
    const compliance = computePlanningCompliance({
      deadlines: planningDeadlines,
      documents: planningDocuments,
      assignments: assigns,
      filterTeacherUser: isProf ? user : null,
    });

    if (isProf) {
      // 2a. Ajustes solicitados pela Coordenação
      const adjustments = compliance.items.filter(i => i.state === 'ajuste_solicitado');
      if (adjustments.length > 0) {
        const first = adjustments[0];
        reminders.push({
          id: `rem_plan_adj_${adjustments.length}_${first.document?.id || first.deadline.id}`,
          category: 'planejamento',
          priority: 'alta',
          title:
            adjustments.length === 1
              ? `Ajuste solicitado pela Coordenação: ${PLANNING_DOC_TYPE_LABELS[first.deadline.tipoDocumento]}`
              : `${adjustments.length} materiais com ajuste solicitado pela Coordenação`,
          message: `${first.discipline} (${first.className}) — revise o comentário da Coordenação e reenvie o material.`,
          dueLabel: 'Ajuste pendente',
          actionModule: 'planejamento',
          actionSubTab: 'meu_guia',
          actionLabel: 'Revisar Material',
        });
      }

      // 2b. Materiais atrasados
      const overdue = compliance.items.filter(i => i.state === 'atrasado');
      if (overdue.length > 0) {
        const first = overdue[0];
        const lateDays = Math.abs(daysBetweenIso(today, first.deadline.dataLimiteEntrega));
        reminders.push({
          id: `rem_plan_overdue_${overdue.length}_${first.deadline.id}`,
          category: 'planejamento',
          priority: 'alta',
          title:
            overdue.length === 1
              ? `Material atrasado: ${first.deadline.titulo}`
              : `Lembrete urgente: ${overdue.length} entregas de material em atraso`,
          message: `${first.discipline} (${first.className}) venceu em ${formatIsoDateBr(first.deadline.dataLimiteEntrega)}. Envie assim que possível.`,
          dueLabel: lateDays > 0 ? `Atrasado há ${lateDays} dia(s)` : 'Vencido',
          actionModule: 'planejamento',
          actionSubTab: 'meu_guia',
          actionLabel: 'Enviar Material',
        });
      }

      // 2c. Materiais com prazo próximo (próximos 5 dias)
      const upcoming = compliance.items
        .filter(i => {
          if (i.state !== 'pendente' && i.state !== 'vence_em_breve') return false;
          const diff = daysBetweenIso(today, i.deadline.dataLimiteEntrega);
          return diff >= 0 && diff <= 5;
        })
        .sort((a, b) => a.deadline.dataLimiteEntrega.localeCompare(b.deadline.dataLimiteEntrega));

      if (upcoming.length > 0) {
        const first = upcoming[0];
        const diff = daysBetweenIso(today, first.deadline.dataLimiteEntrega);
        const dueText =
          diff === 0 ? 'Vence hoje' : diff === 1 ? 'Vence amanhã' : `Faltam ${diff} dias`;
        reminders.push({
          id: `rem_plan_due_${first.deadline.id}_${upcoming.length}`,
          category: 'planejamento',
          priority: diff <= 1 ? 'alta' : 'media',
          title:
            upcoming.length === 1
              ? `Lembrete de envio: ${first.deadline.titulo}`
              : `Lembrete: ${upcoming.length} materiais para enviar nos próximos dias`,
          message: `${first.discipline} (${first.className}) — prazo final em ${formatIsoDateBr(first.deadline.dataLimiteEntrega)}.`,
          dueLabel: dueText,
          actionModule: 'planejamento',
          actionSubTab: 'meu_guia',
          actionLabel: 'Abrir Planejamento',
        });
      }
    } else if (isGestaoOrAdmin) {
      if (compliance.awaitingReviewCount > 0) {
        reminders.push({
          id: `rem_coord_review_${compliance.awaitingReviewCount}`,
          category: 'planejamento',
          priority: 'media',
          title: `${compliance.awaitingReviewCount} planejamento(s) enviado(s) aguardando validação`,
          message: 'Professores enviaram materiais pedagógicos para conferência e aprovação da Coordenação.',
          dueLabel: 'Aguardando validação',
          actionModule: 'planejamento',
          actionSubTab: 'coordenacao',
          actionLabel: 'Validar Materiais',
        });
      }
      if (compliance.overdueCount > 0) {
        reminders.push({
          id: `rem_coord_overdue_${compliance.overdueCount}`,
          category: 'planejamento',
          priority: 'alta',
          title: `${compliance.overdueCount} entrega(s) de planejamento em atraso na escola`,
          message: 'Acompanhe o painel da Coordenação e envie lembrete aos docentes pendentes.',
          dueLabel: 'Em atraso',
          actionModule: 'planejamento',
          actionSubTab: 'coordenacao',
          actionLabel: 'Ver Painel',
        });
      }
    }
  }

  // 3. OCORRÊNCIAS AGUARDANDO MEDIAÇÃO (Gestão / Admin)
  if (isModuleEnabled(school, 'ocorrencias') && isGestaoOrAdmin && pendingMediationsCount > 0) {
    reminders.push({
      id: `rem_ocorrencias_pendentes_${pendingMediationsCount}`,
      category: 'ocorrencia',
      priority: 'alta',
      title: `${pendingMediationsCount} ocorrência(s) aguardando mediação da Gestão`,
      message: 'Registre a devolutiva para que os professores autores e tutores sejam notificados automaticamente.',
      dueLabel: 'Pendente',
      actionModule: 'ocorrencias',
      actionSubTab: 'gestao',
      actionLabel: 'Abrir Mediação',
    });
  }

  // 4. SÍNTESE BIMESTRAL: LEMBRETE DE LANÇAMENTO NA SALA DO FUTURO
  if (isModuleEnabled(school, 'sintese_bimestral') && synthesisSheets.length > 0 && (isProf || isGestaoOrAdmin)) {
    const openSheets = synthesisSheets.filter(s => !s.fechado);
    if (isProf) {
      const pendingMyDiscs: { className: string; discName: string; bim: string }[] = [];
      for (const sheet of openSheets) {
        for (const d of sheet.disciplinas || []) {
          if (d.professorNome && doesNameMatchUser(d.professorNome, user) && !d.salaDoFuturoLancado) {
            pendingMyDiscs.push({ className: sheet.className, discName: d.nome, bim: sheet.bimestre });
          }
        }
      }
      if (pendingMyDiscs.length > 0) {
        const first = pendingMyDiscs[0];
        reminders.push({
          id: `rem_sintese_sf_${pendingMyDiscs.length}_${first.bim}`,
          category: 'sintese',
          priority: 'baixa',
          title: `Lembrete de Síntese Bimestral: ${pendingMyDiscs.length} turma(s) pendente(s) na Sala do Futuro`,
          message: `Ex.: ${first.discName} (${first.className} · ${first.bim}) ainda sem confirmação de lançamento na Sala do Futuro.`,
          dueLabel: 'Em aberto',
          actionModule: 'sintese_bimestral',
          actionLabel: 'Abrir Síntese',
        });
      }
    }
  }

  // 5. EVENTOS PRÓXIMOS DO CALENDÁRIO LETIVO (Próximos 3 dias)
  if (calendar && Array.isArray(calendar.events) && calendar.events.length > 0) {
    const importantTypes = new Set(['conselho_classe', 'reuniao_pedagogica', 'sabado_letivo', 'reposicao']);
    const upcomingEvents = calendar.events
      .filter(ev => {
        if (!importantTypes.has(ev.type)) return false;
        const diff = daysBetweenIso(today, ev.date);
        return diff >= 0 && diff <= 3;
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    if (upcomingEvents.length > 0) {
      const ev = upcomingEvents[0];
      const diff = daysBetweenIso(today, ev.date);
      reminders.push({
        id: `rem_cal_${ev.id}_${ev.date}`,
        category: 'comunicado',
        priority: diff === 0 ? 'alta' : 'baixa',
        title: `Calendário Letivo: ${ev.title}`,
        message: `Agendado para ${formatBrDateWithWeekday(ev.date)}${ev.notes ? ` — ${ev.notes}` : ''}.`,
        dueLabel: diff === 0 ? 'Hoje' : diff === 1 ? 'Amanhã' : `Em ${diff} dias`,
        actionModule: 'grade_calendario',
        actionLabel: 'Ver Calendário',
      });
    }
  }

  const snoozed = getSnoozedReminderIdsToday(user);
  return reminders.filter(r => !snoozed.has(r.id));
}
