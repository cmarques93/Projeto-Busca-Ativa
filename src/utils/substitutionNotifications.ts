import {
  AbsentTeacherLessonPlan,
  SchoolClass,
  TeacherSubstitutionRecord,
  TimetableWorkspace,
  UserSession,
} from '../types';
import { storageService } from '../data/storageService';
import {
  WEEKDAYS,
  buildTeacherTimetableView,
  getEffectiveSchoolPeriods,
  getWeekdayFromDateStr,
  normalizeTeacherKey,
} from './timetableEngine';
import { getLocalTodayStr } from './reportCalculator';

/**
 * Remove prefixos honoríficos comuns ("Prof.", "Profª", "Professor(a)") para comparação segura de nomes.
 */
function stripTeacherHonorific(name: string): string {
  return String(name || '')
    .replace(/^(prof\.?a?|professora?)\s+/i, '')
    .trim();
}

/**
 * Extrai primeiro token normalizado do nome do docente (sem acentos, minúsculo).
 */
function getFirstNameToken(name: string): string {
  const cleaned = normalizeTeacherKey(stripTeacherHonorific(name));
  return cleaned.split(/\s+/)[0] || '';
}

/**
 * Retorna todas as chaves possíveis que representam o usuário logado na grade horária.
 */
export function resolveCanonicalTeacherNamesForUser(
  user: UserSession | null | undefined,
  workspace: TimetableWorkspace | null | undefined
): Set<string> {
  const keys = new Set<string>();
  if (!user) return keys;

  const userKey = normalizeTeacherKey(stripTeacherHonorific(user.name));
  if (userKey) keys.add(userKey);

  const rawUserKey = normalizeTeacherKey(user.name);
  if (rawUserKey) keys.add(rawUserKey);

  if (workspace && Array.isArray(workspace.teachers)) {
    for (const t of workspace.teachers) {
      const tClean = normalizeTeacherKey(stripTeacherHonorific(t.name));
      const matchedById = Boolean(user.id && (t.userId === user.id || t.id === user.id));
      const matchedByName = Boolean(tClean && tClean === userKey);
      if (matchedById || matchedByName) {
        if (tClean) keys.add(tClean);
        const rawT = normalizeTeacherKey(t.name);
        if (rawT) keys.add(rawT);
      }
    }
  }

  return keys;
}

/**
 * Verifica se um nome de professor na grade/substituição corresponde ao usuário logado.
 * Suporta correspondência exata, vínculo via userId em workspace.teachers e correspondência segura por primeiro nome.
 */
export function isTeacherMatchingUser(
  teacherName: string | undefined,
  user: UserSession | null | undefined,
  workspace: TimetableWorkspace | null | undefined
): boolean {
  if (!teacherName || !user) return false;
  const targetClean = normalizeTeacherKey(stripTeacherHonorific(teacherName));
  const targetRaw = normalizeTeacherKey(teacherName);
  if (!targetClean) return false;

  const userKeys = resolveCanonicalTeacherNamesForUser(user, workspace);
  if (userKeys.has(targetClean) || userKeys.has(targetRaw)) {
    return true;
  }

  // Correspondência por primeiro nome + sobrenome ou primeiro nome único na grade
  const userFirst = getFirstNameToken(user.name);
  const targetFirst = getFirstNameToken(teacherName);
  if (!userFirst || !targetFirst || userFirst !== targetFirst) {
    return false;
  }

  // Se o nome da grade é apenas o primeiro nome (ex: "Cláudio") ou o nome do usuário começa exatamente com ele
  const targetTokens = targetClean.split(/\s+/).filter(Boolean);
  const userTokens = normalizeTeacherKey(stripTeacherHonorific(user.name)).split(/\s+/).filter(Boolean);

  if (targetTokens.length === 1 || userTokens.length === 1) {
    // Verifica se não há ambiguidade com outro professor na grade com mesmo primeiro nome
    const allNames = new Set<string>();
    (workspace?.teachers || []).forEach(t => {
      const k = normalizeTeacherKey(stripTeacherHonorific(t.name));
      if (k) allNames.add(k);
    });
    (workspace?.cells || []).forEach(c => {
      if (c.teacherName) {
        const k = normalizeTeacherKey(stripTeacherHonorific(c.teacherName));
        if (k) allNames.add(k);
      }
    });
    const sameFirstNames = Array.from(allNames).filter(n => n.split(/\s+/)[0] === userFirst);
    // Se só existe 1 nome distinto com aquele primeiro nome OU o único distinto é abreviação do nome do usuário
    if (sameFirstNames.length <= 1) return true;
    const allArePrefixesOfUser = sameFirstNames.every(
      n => n === targetClean || userKeys.has(n) || n.split(/\s+/).length === 1
    );
    if (allArePrefixesOfUser) return true;
  }

  return false;
}

/**
 * Encontra o nome exato utilizado na Grade por Professor para o usuário logado.
 */
export function resolveGridTeacherNameForUser(
  user: UserSession | null | undefined,
  workspace: TimetableWorkspace,
  classes: SchoolClass[]
): string {
  if (!user) return '';
  const teacherGrid = buildTeacherTimetableView(workspace, classes);
  const matched = teacherGrid.teachers.find(t => isTeacherMatchingUser(t.teacherName, user, workspace));
  if (matched) return matched.teacherName;

  const profile = (workspace.teachers || []).find(
    t =>
      (user.id && (t.userId === user.id || t.id === user.id)) ||
      isTeacherMatchingUser(t.name, user, workspace)
  );
  return profile?.name || user.name;
}

/**
 * Retorna todas as substituições confirmadas em que o usuário é o PROFESSOR SUBSTITUTO.
 * Ordena próximas/hoje primeiro (mais próxima no topo), seguidas pelas anteriores (mais recente primeiro).
 */
export function getSubstitutionsForSubstitute(
  workspace: TimetableWorkspace | null | undefined,
  user: UserSession | null | undefined,
  todayYmd: string = getLocalTodayStr()
): TeacherSubstitutionRecord[] {
  if (!workspace || !user) return [];
  const subs = (workspace.substitutions || []).filter(
    s => s.status === 'confirmada' && isTeacherMatchingUser(s.substituteTeacherName, user, workspace)
  );

  const upcoming = subs
    .filter(s => s.date >= todayYmd)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return a.periodNumber - b.periodNumber;
    });

  const past = subs
    .filter(s => s.date < todayYmd)
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return a.periodNumber - b.periodNumber;
    });

  return [...upcoming, ...past];
}

/**
 * Retorna substituições futuras ou de hoje em que o professor substituto ainda NÃO confirmou ciência.
 */
export function getUnreadUpcomingSubstitutions(
  workspace: TimetableWorkspace | null | undefined,
  user: UserSession | null | undefined,
  todayYmd: string = getLocalTodayStr()
): TeacherSubstitutionRecord[] {
  return getSubstitutionsForSubstitute(workspace, user, todayYmd).filter(
    s => s.date >= todayYmd && !s.acknowledgedBySubstituteAt
  );
}

/**
 * Busca o roteiro deixado pelo professor ausente para uma data, aula e turma específicas.
 */
export function getSubstitutionPlanForSlot(
  workspace: TimetableWorkspace | null | undefined,
  date: string,
  periodId: string,
  classId: string
): AbsentTeacherLessonPlan | undefined {
  if (!workspace || !Array.isArray(workspace.substitutionPlans)) return undefined;
  return workspace.substitutionPlans.find(
    p => p.date === date && p.periodId === periodId && p.classId === classId
  );
}

/**
 * Resolve o conteúdo efetivo do que deve ser trabalhado em uma substituição,
 * combinando o registro da substituição com o roteiro do professor ausente (sempre priorizando o mais recente).
 */
export function resolveEffectiveActivityForSubstitution(
  sub: TeacherSubstitutionRecord,
  workspace: TimetableWorkspace | null | undefined
): {
  instructions: string;
  resources: string;
  updatedBy?: string;
  updatedAt?: string;
  isFromNotesFallback?: boolean;
} {
  const linkedPlan = getSubstitutionPlanForSlot(workspace, sub.date, sub.periodId, sub.classId);

  const subHasActivity = Boolean(sub.activityInstructions?.trim() || sub.activityResources?.trim());
  const planHasActivity = Boolean(linkedPlan?.activityInstructions?.trim() || linkedPlan?.activityResources?.trim());

  if (planHasActivity && (!subHasActivity || (linkedPlan!.updatedAt || '') >= (sub.activityUpdatedAt || ''))) {
    return {
      instructions: linkedPlan!.activityInstructions.trim(),
      resources: (linkedPlan!.activityResources || '').trim(),
      updatedBy: linkedPlan!.updatedBy,
      updatedAt: linkedPlan!.updatedAt,
    };
  }

  if (subHasActivity) {
    return {
      instructions: (sub.activityInstructions || '').trim(),
      resources: (sub.activityResources || '').trim(),
      updatedBy: sub.activityUpdatedBy || sub.recordedBy,
      updatedAt: sub.activityUpdatedAt || sub.recordedAt,
    };
  }

  if (sub.notes && sub.notes.trim()) {
    return {
      instructions: sub.notes.trim(),
      resources: '',
      updatedBy: sub.recordedBy,
      updatedAt: sub.recordedAt,
      isFromNotesFallback: true,
    };
  }

  return { instructions: '', resources: '' };
}

/**
 * Retorna a faixa de horário (ex: "08:30–09:15") de um período no workspace.
 */
export function getPeriodTimeRange(
  workspace: TimetableWorkspace | null | undefined,
  periodId: string,
  periodNumber?: number
): string {
  if (!workspace) return '';
  const periods = getEffectiveSchoolPeriods(workspace);
  const found =
    periods.find(p => p.id === periodId) ||
    (periodNumber ? periods.find(p => p.number === periodNumber) : undefined);
  if (!found || !found.start || !found.end) return '';
  return `${found.start}–${found.end}`;
}

/**
 * Formata YYYY-MM-DD para "DD/MM/YYYY (Dia da semana)".
 */
export function formatBrDateWithWeekday(ymd: string): string {
  const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  const br = `${m[3]}/${m[2]}/${m[1]}`;
  const dow = getWeekdayFromDateStr(ymd);
  const wd = WEEKDAYS.find(w => w.id === dow)?.label;
  return wd ? `${br} (${wd})` : br;
}

/**
 * Formata timestamp ISO curto para exibição "DD/MM às HH:mm".
 */
export function formatShortTimestamp(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} às ${hh}:${min}`;
}

/**
 * Retorna rótulo relativo ("HOJE", "AMANHÃ" ou null).
 */
export function getRelativeDateBadge(ymd: string, todayYmd: string = getLocalTodayStr()): 'HOJE' | 'AMANHÃ' | null {
  if (ymd === todayYmd) return 'HOJE';
  const m = todayYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const tomorrow = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  const tomYmd = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  if (ymd === tomYmd) return 'AMANHÃ';
  return null;
}

/**
 * Marca ciência do professor substituto em uma ou mais substituições e persiste no Firestore.
 */
export function acknowledgeSubstitutionsInWorkspace(
  workspace: TimetableWorkspace,
  substitutionIds: string[],
  schoolId?: string
): TimetableWorkspace {
  const idSet = new Set(substitutionIds);
  const nowIso = new Date().toISOString();
  const nextSubs = (workspace.substitutions || []).map(sub =>
    idSet.has(sub.id)
      ? {
          ...sub,
          acknowledgedBySubstituteAt: sub.acknowledgedBySubstituteAt || nowIso,
        }
      : sub
  );

  const saved = storageService.saveTimetableWorkspace(
    {
      ...workspace,
      substitutions: nextSubs,
    },
    false,
    schoolId || workspace.schoolId
  );

  window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'timetable' } }));
  return saved;
}

/**
 * Salva/atualiza roteiros deixados pelo professor ausente em workspace.substitutionPlans
 * e sincroniza automaticamente com qualquer substituição já escalada para os mesmos slots.
 */
export function saveAbsentTeacherPlansInWorkspace(
  workspace: TimetableWorkspace,
  plansToSave: AbsentTeacherLessonPlan[],
  schoolId?: string
): TimetableWorkspace {
  const existingPlans = [...(workspace.substitutionPlans || [])];

  for (const plan of plansToSave) {
    const idx = existingPlans.findIndex(
      p => p.date === plan.date && p.periodId === plan.periodId && p.classId === plan.classId
    );
    const hasContent = Boolean(plan.activityInstructions.trim() || (plan.activityResources || '').trim());

    if (!hasContent) {
      if (idx >= 0) existingPlans.splice(idx, 1);
      continue;
    }

    if (idx >= 0) {
      existingPlans[idx] = {
        ...existingPlans[idx],
        ...plan,
        id: existingPlans[idx].id,
      };
    } else {
      existingPlans.push(plan);
    }
  }

  // Atualiza automaticamente substituições já confirmadas para esses mesmos slots (date + periodId + classId)
  const planByKey = new Map(plansToSave.map(p => [`${p.date}__${p.periodId}__${p.classId}`, p]));
  const nextSubs = (workspace.substitutions || []).map(sub => {
    const matched = planByKey.get(`${sub.date}__${sub.periodId}__${sub.classId}`);
    if (!matched) return sub;
    return {
      ...sub,
      activityInstructions: matched.activityInstructions.trim() || undefined,
      activityResources: matched.activityResources?.trim() || undefined,
      activityUpdatedBy: matched.updatedBy,
      activityUpdatedAt: matched.updatedAt,
    };
  });

  const saved = storageService.saveTimetableWorkspace(
    {
      ...workspace,
      substitutionPlans: existingPlans,
      substitutions: nextSubs,
    },
    false,
    schoolId || workspace.schoolId
  );

  window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'timetable' } }));
  return saved;
}
