import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  CheckSquare,
  Copy,
  Download,
  FileSpreadsheet,
  GraduationCap,
  HeartHandshake,
  Plus,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  School,
  SchoolClass,
  Student,
  UserSession,
  isAcademicYearArchived,
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import { registrarAuditoria } from '../lib/auditService';
import { getStudentDuaSummary, hasStudentDua } from '../utils/studentRiskUtils';

export interface YearTransitionClassesStudentsSectionProps {
  school: School;
  currentUser: UserSession;
  onDataChanged?: () => void;
  onCountsChange?: (counts: {
    classes2027Count: number;
    students2027Count: number;
    dua2027Count: number;
  }) => void;
  showToast: (texto: string, tipo?: 'sucesso' | 'erro', duracao?: number) => void;
}

type SubPanelMode = 'turmas_2027' | 'progressao_2026_2027';

type NormalizedShift = 'Manhã' | 'Tarde' | 'Integral' | 'Noite';

interface CloneClassDraft {
  sourceId: string;
  selected: boolean;
  alreadyExists: boolean;
  name: string;
  grade: string;
  shift: NormalizedShift;
  totalStudents: number;
  room: string;
}

interface ParsedIncomingStudentRow {
  rowNumber: number;
  name: string;
  ra: string;
  rawClassName: string;
  matchedClassId: string;
  guardianName: string;
  guardianPhone: string;
  guardianRelationship: string;
  duaEnabled: boolean;
  duaNeeds: string;
  alreadyExistsIn2027: boolean;
  warning?: string;
}

interface ProgressionSuggestion {
  student: Student;
  sourceClassName: string;
  sourceGradeLabel: string;
  isConcluinte: boolean;
  nextGradeKey: string;
  nextGradeLabel: string;
  suggestedClassId: string;
  isDua: boolean;
  duaSummary: string;
  alreadyIn2027: boolean;
}

const SHIFT_OPTIONS: NormalizedShift[] = ['Manhã', 'Tarde', 'Integral', 'Noite'];

const GRADE_OPTIONS = [
  '6º Ano',
  '7º Ano',
  '8º Ano',
  '9º Ano',
  '1ª Série',
  '2ª Série',
  '3ª Série',
];

function normalizeText(raw: string | undefined | null): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeHeaderKey(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normalizeShift(raw?: string): NormalizedShift {
  const norm = normalizeText(raw);
  if (norm.includes('tarde') || norm.includes('vespert')) return 'Tarde';
  if (norm.includes('integ') || norm.includes('pei')) return 'Integral';
  if (norm.includes('noit') || norm.includes('notur')) return 'Noite';
  return 'Manhã';
}

function parseBooleanFlag(raw: unknown): boolean {
  const norm = normalizeHeaderKey(String(raw || ''));
  return ['sim', 's', 'true', '1', 'x', 'yes', 'dua', 'aee', 'paee'].includes(norm);
}

function sanitizeSafeId(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 72);
}

/**
 * Extrai a etapa/série padronizada (6º..9º Ano, 1ª..3ª Série) e a letra da turma (A, B, C...)
 */
function extractGradeAndSection(rawGrade?: string, rawClassName?: string): {
  gradeKey: '6ef' | '7ef' | '8ef' | '9ef' | '1em' | '2em' | '3em' | 'unknown';
  gradeLabel: string;
  section: string;
} {
  const combined = `${rawGrade || ''} ${rawClassName || ''}`.trim();
  const norm = normalizeText(combined);

  // Detecta letra/sufixo da turma (ex: "6º A", "1ª Série B", "9º Ano C")
  const sectionMatch = String(rawClassName || '').match(/(?:^|\s|[-–])([A-Za-z])(?:\s|$|\))/);
  const section = sectionMatch ? sectionMatch[1].toUpperCase() : '';

  if (/\b6\s*[º°o]?\b/.test(norm)) {
    return { gradeKey: '6ef', gradeLabel: '6º Ano', section };
  }
  if (/\b7\s*[º°o]?\b/.test(norm)) {
    return { gradeKey: '7ef', gradeLabel: '7º Ano', section };
  }
  if (/\b8\s*[º°o]?\b/.test(norm)) {
    return { gradeKey: '8ef', gradeLabel: '8º Ano', section };
  }
  if (/\b9\s*[º°o]?\b/.test(norm)) {
    return { gradeKey: '9ef', gradeLabel: '9º Ano', section };
  }
  if (/\b1\s*[ªº°a]?\s*(serie|em|medio|ano em)?\b/.test(norm) || /^1[aªº°]?\b/.test(norm)) {
    return { gradeKey: '1em', gradeLabel: '1ª Série', section };
  }
  if (/\b2\s*[ªº°a]?\s*(serie|em|medio|ano em)?\b/.test(norm) || /^2[aªº°]?\b/.test(norm)) {
    return { gradeKey: '2em', gradeLabel: '2ª Série', section };
  }
  if (/\b3\s*[ªº°a]?\s*(serie|em|medio|ano em)?\b/.test(norm) || /^3[aªº°]?\b/.test(norm)) {
    return { gradeKey: '3em', gradeLabel: '3ª Série', section };
  }

  return { gradeKey: 'unknown', gradeLabel: rawGrade || rawClassName || 'Não definida', section };
}

function getNextGradeInfo(gradeKey: string): {
  isConcluinte: boolean;
  nextGradeKey: string;
  nextGradeLabel: string;
} {
  switch (gradeKey) {
    case '6ef':
      return { isConcluinte: false, nextGradeKey: '7ef', nextGradeLabel: '7º Ano' };
    case '7ef':
      return { isConcluinte: false, nextGradeKey: '8ef', nextGradeLabel: '8º Ano' };
    case '8ef':
      return { isConcluinte: false, nextGradeKey: '9ef', nextGradeLabel: '9º Ano' };
    case '9ef':
      return { isConcluinte: false, nextGradeKey: '1em', nextGradeLabel: '1ª Série' };
    case '1em':
      return { isConcluinte: false, nextGradeKey: '2em', nextGradeLabel: '2ª Série' };
    case '2em':
      return { isConcluinte: false, nextGradeKey: '3em', nextGradeLabel: '3ª Série' };
    case '3em':
      return { isConcluinte: true, nextGradeKey: 'concluinte', nextGradeLabel: 'Concluinte EM' };
    default:
      return { isConcluinte: false, nextGradeKey: 'unknown', nextGradeLabel: 'Definir turma 2027' };
  }
}

function findBestTargetClass2027(
  classes2027: SchoolClass[],
  nextGradeKey: string,
  preferredSection: string
): string {
  if (classes2027.length === 0 || nextGradeKey === 'concluinte' || nextGradeKey === 'unknown') {
    return '';
  }
  const matchingGrade = classes2027.filter(
    cls => extractGradeAndSection(cls.grade, cls.name).gradeKey === nextGradeKey
  );
  if (matchingGrade.length === 0) return '';
  if (preferredSection) {
    const exactSection = matchingGrade.find(
      cls => extractGradeAndSection(cls.grade, cls.name).section === preferredSection
    );
    if (exactSection) return exactSection.id;
  }
  return matchingGrade[0].id;
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const YearTransitionClassesStudentsSection: React.FC<
  YearTransitionClassesStudentsSectionProps
> = ({ school, currentUser, onDataChanged, onCountsChange, showToast }) => {
  const schoolId = school?.id || storageService.getActiveSchoolId();
  const is2026Archived = isAcademicYearArchived(school, 2026);
  const is2027Archived = isAcademicYearArchived(school, 2027);

  const [subPanel, setSubPanel] = useState<SubPanelMode>('turmas_2027');

  // === Dados isolados de 2026 e 2027 ===
  const [classes2026, setClasses2026] = useState<SchoolClass[]>(() =>
    storageService.getClasses(schoolId, 2026)
  );
  const [classes2027, setClasses2027] = useState<SchoolClass[]>(() =>
    storageService.getClasses(schoolId, 2027)
  );
  const [students2026, setStudents2026] = useState<Student[]>(() =>
    storageService.getStudents(undefined, schoolId, 2026)
  );
  const [students2027, setStudents2027] = useState<Student[]>(() =>
    storageService.getStudents(undefined, schoolId, 2027)
  );
  const [isHydrating, setIsHydrating] = useState(false);
  const [showPurge2027Confirm, setShowPurge2027Confirm] = useState(false);
  const [isPurging2027Students, setIsPurging2027Students] = useState(false);

  const canPurge2027Students =
    currentUser?.role === 'admin_escola' ||
    currentUser?.role === 'super_admin' ||
    currentUser?.baseRole === 'super_admin' ||
    currentUser?.isUniversal === true;

  const refreshLocalAndRemote = useCallback(async () => {
    const localC26 = storageService.getClasses(schoolId, 2026);
    const localC27 = storageService.getClasses(schoolId, 2027);
    const localS26 = storageService.getStudents(undefined, schoolId, 2026);
    const localS27 = storageService.getStudents(undefined, schoolId, 2027);

    setClasses2026(localC26);
    setClasses2027(localC27);
    setStudents2026(localS26);
    setStudents2027(localS27);

    if (isDemoModeActive()) return;

    setIsHydrating(true);
    try {
      const [remoteC26, remoteC27, remoteS26, remoteS27] = await Promise.all([
        firestoreService.getClasses(schoolId, 2026).catch(() => []),
        firestoreService.getClasses(schoolId, 2027).catch(() => []),
        firestoreService.getStudents(schoolId, 2026).catch(() => []),
        firestoreService.getStudents(schoolId, 2027).catch(() => []),
      ]);

      if (remoteC26.length > 0) {
        storageService.setClasses(remoteC26, schoolId, 2026);
        setClasses2026(remoteC26);
      }
      if (remoteC27.length > 0) {
        storageService.setClasses(remoteC27, schoolId, 2027);
        setClasses2027(remoteC27);
      }
      if (remoteS26.length > 0) {
        storageService.setStudents(remoteS26, schoolId, 2026);
        setStudents2026(remoteS26);
      }
      // Para 2027, sincroniza integralmente com a nuvem (inclusive 0 estudantes)
      storageService.setStudents(remoteS27, schoolId, 2027);
      setStudents2027(remoteS27);
    } finally {
      setIsHydrating(false);
    }
  }, [schoolId]);

  useEffect(() => {
    void refreshLocalAndRemote();
  }, [refreshLocalAndRemote]);

  // Notifica contadores em tempo real para o Checklist de Prontidão 2027
  useEffect(() => {
    const active2027 = students2027.filter(
      s => s.status !== 'transferido' && s.status !== 'concluinte'
    );
    const dua2027Count = active2027.filter(s => hasStudentDua(s)).length;
    onCountsChange?.({
      classes2027Count: classes2027.length,
      students2027Count: active2027.length,
      dua2027Count,
    });
  }, [classes2027, students2027, onCountsChange]);

  // === Contadores por turma em 2027 ===
  const studentCountsByClass2027 = useMemo(() => {
    const map = new Map<string, { total: number; dua: number }>();
    for (const st of students2027) {
      if (st.status === 'transferido' || st.status === 'concluinte') continue;
      const cur = map.get(st.classId) || { total: 0, dua: 0 };
      cur.total += 1;
      if (hasStudentDua(st)) cur.dua += 1;
      map.set(st.classId, cur);
    }
    return map;
  }, [students2027]);

  // =========================================================================
  // MODAL 1: CLONAR TURMAS DE 2026 PARA 2027
  // =========================================================================
  const [isCloneModalOpen, setIsCloneModalOpen] = useState(false);
  const [cloneDrafts, setCloneDrafts] = useState<CloneClassDraft[]>([]);
  const [isSavingClone, setIsSavingClone] = useState(false);

  const openCloneClassesModal = () => {
    const existingNames2027 = new Set(classes2027.map(c => normalizeText(c.name)));
    const drafts: CloneClassDraft[] = classes2026
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
      .map(c => {
        const alreadyExists = existingNames2027.has(normalizeText(c.name));
        return {
          sourceId: c.id,
          selected: !alreadyExists,
          alreadyExists,
          name: c.name,
          grade: c.grade || extractGradeAndSection(c.grade, c.name).gradeLabel,
          shift: normalizeShift(c.shift),
          totalStudents: Number(c.totalStudents) > 0 ? Number(c.totalStudents) : 35,
          room: c.room || '',
        };
      });
    setCloneDrafts(drafts);
    setIsCloneModalOpen(true);
  };

  const handleConfirmCloneClasses = async () => {
    if (is2027Archived) {
      showToast('O ano letivo 2027 está arquivado e não permite alterações.', 'erro');
      return;
    }
    const chosen = cloneDrafts.filter(d => d.selected && d.name.trim());
    if (chosen.length === 0) {
      showToast('Selecione ao menos uma turma para criar em 2027.', 'erro');
      return;
    }

    setIsSavingClone(true);
    try {
      const existingNames = new Set(classes2027.map(c => normalizeText(c.name)));
      const created: SchoolClass[] = [];

      chosen.forEach((draft, idx) => {
        if (existingNames.has(normalizeText(draft.name))) return;
        const newCls: SchoolClass = {
          id: `cls-2027-${sanitizeSafeId(draft.name)}-${Date.now().toString(36)}-${idx}`,
          name: draft.name.trim(),
          grade: draft.grade.trim() || extractGradeAndSection(draft.grade, draft.name).gradeLabel,
          shift: draft.shift,
          totalStudents: Math.max(1, Number(draft.totalStudents) || 35),
          room: draft.room.trim() || undefined,
          schoolId,
          anoLetivo: 2027,
        };
        created.push(newCls);
        existingNames.add(normalizeText(newCls.name));
      });

      if (created.length === 0) {
        showToast('Todas as turmas selecionadas já existem em 2027.', 'erro');
        setIsSavingClone(false);
        return;
      }

      const nextClasses2027 = [...classes2027, ...created].sort((a, b) =>
        a.name.localeCompare(b.name, 'pt-BR')
      );
      storageService.setClasses(nextClasses2027, schoolId, 2027);
      for (const cls of created) {
        await firestoreService.saveClass(cls, schoolId, 2027);
      }

      void registrarAuditoria(
        'CLONOU_TURMAS_2026_PARA_2027',
        'virada_ano_letivo',
        `${schoolId}_2027`,
        `Clonou ${created.length} turma(s) de 2026 para 2027 (${created.map(c => c.name).join(', ')}) por ${currentUser.name}.`,
        { schoolId }
      );

      setClasses2027(nextClasses2027);
      setIsCloneModalOpen(false);
      onDataChanged?.();
      showToast(
        `${created.length} turma(s) criada(s) em 2027 com isolamento total de 2026!`,
        'sucesso',
        5000
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao clonar turmas para 2027.', 'erro');
    } finally {
      setIsSavingClone(false);
    }
  };

  // =========================================================================
  // MODAL 2: CRIAR NOVA TURMA EM 2027
  // =========================================================================
  const [isNewClassModalOpen, setIsNewClassModalOpen] = useState(false);
  const [newClassName, setNewClassName] = useState('');
  const [newClassGrade, setNewClassGrade] = useState('6º Ano');
  const [newClassShift, setNewClassShift] = useState<NormalizedShift>('Integral');
  const [newClassCapacity, setNewClassCapacity] = useState<number>(35);
  const [newClassRoom, setNewClassRoom] = useState('');
  const [isSavingNewClass, setIsSavingNewClass] = useState(false);

  const handleSaveNewClass2027 = async (e: React.FormEvent) => {
    e.preventDefault();
    if (is2027Archived) {
      showToast('O ano letivo 2027 está arquivado.', 'erro');
      return;
    }
    const cleanName = newClassName.trim();
    if (!cleanName) {
      showToast('Informe o nome da turma (ex: 6º Ano A).', 'erro');
      return;
    }
    if (classes2027.some(c => normalizeText(c.name) === normalizeText(cleanName))) {
      showToast(`Já existe uma turma "${cleanName}" cadastrada em 2027.`, 'erro');
      return;
    }

    setIsSavingNewClass(true);
    try {
      const newCls: SchoolClass = {
        id: `cls-2027-${sanitizeSafeId(cleanName)}-${Date.now().toString(36)}`,
        name: cleanName,
        grade: newClassGrade.trim() || extractGradeAndSection('', cleanName).gradeLabel,
        shift: newClassShift,
        totalStudents: Math.max(1, Number(newClassCapacity) || 35),
        room: newClassRoom.trim() || undefined,
        schoolId,
        anoLetivo: 2027,
      };
      const nextClasses2027 = [...classes2027, newCls].sort((a, b) =>
        a.name.localeCompare(b.name, 'pt-BR')
      );
      storageService.setClasses(nextClasses2027, schoolId, 2027);
      await firestoreService.saveClass(newCls, schoolId, 2027);

      void registrarAuditoria(
        'CRIOU_TURMA_2027',
        'virada_ano_letivo',
        newCls.id,
        `Criou a turma ${newCls.name} (${newCls.grade} • ${newCls.shift}) para o ano letivo 2027.`,
        { schoolId }
      );

      setClasses2027(nextClasses2027);
      setIsNewClassModalOpen(false);
      setNewClassName('');
      setNewClassRoom('');
      onDataChanged?.();
      showToast(`Turma "${newCls.name}" criada em 2027!`, 'sucesso');
    } catch (err: any) {
      showToast(err?.message || 'Erro ao criar turma em 2027.', 'erro');
    } finally {
      setIsSavingNewClass(false);
    }
  };

  const handleDeleteClass2027 = async (cls: SchoolClass) => {
    if (is2027Archived) return;
    const countInfo = studentCountsByClass2027.get(cls.id);
    if (countInfo && countInfo.total > 0) {
      showToast(
        `A turma ${cls.name} possui ${countInfo.total} estudante(s) em 2027. Remaneje-os antes de excluir.`,
        'erro'
      );
      return;
    }
    try {
      const nextClasses2027 = classes2027.filter(c => c.id !== cls.id);
      storageService.setClasses(nextClasses2027, schoolId, 2027);
      await firestoreService.deleteClass(cls.id);
      void registrarAuditoria(
        'REMOVEU_TURMA_2027',
        'virada_ano_letivo',
        cls.id,
        `Removeu a turma vazia ${cls.name} do planejamento de 2027.`,
        { schoolId }
      );
      setClasses2027(nextClasses2027);
      onDataChanged?.();
      showToast(`Turma "${cls.name}" removida de 2027.`, 'sucesso');
    } catch (err: any) {
      showToast(err?.message || 'Erro ao remover turma de 2027.', 'erro');
    }
  };

  // =========================================================================
  // SUB-PAINEL 2: PROGRESSÃO DE SÉRIE (REMATRÍCULA INTERNA 2026 -> 2027)
  // =========================================================================
  const class2026ById = useMemo(() => {
    const map = new Map<string, SchoolClass>();
    classes2026.forEach(c => map.set(c.id, c));
    return map;
  }, [classes2026]);

  const ignoredTransferred2026Count = useMemo(
    () => students2026.filter(s => s.status === 'transferido').length,
    [students2026]
  );

  const alreadyProgressed2026Ids = useMemo(() => {
    const promotedIds = new Set<string>();
    const ras2027 = new Set<string>();
    const names2027 = new Set<string>();

    for (const s27 of students2027) {
      if (s27.promotedFromStudentId) promotedIds.add(s27.promotedFromStudentId);
      const ra = normalizeText(s27.ra);
      if (ra) ras2027.add(ra);
      names2027.add(normalizeText(s27.name));
    }

    const matched = new Set<string>();
    for (const s26 of students2026) {
      if (s26.status === 'concluinte') {
        matched.add(s26.id);
        continue;
      }
      const ra26 = normalizeText(s26.ra);
      if (
        promotedIds.has(s26.id) ||
        (ra26 && ras2027.has(ra26)) ||
        names2027.has(normalizeText(s26.name))
      ) {
        matched.add(s26.id);
      }
    }
    return matched;
  }, [students2026, students2027]);

  const progressionRows = useMemo<ProgressionSuggestion[]>(() => {
    return students2026
      .filter(s => s.status !== 'transferido')
      .map(st => {
        const cls26 = class2026ById.get(st.classId);
        const sourceClassName = st.className || cls26?.name || 'Sem turma';
        const parsed = extractGradeAndSection(cls26?.grade, sourceClassName);
        const nextInfo = getNextGradeInfo(parsed.gradeKey);
        const suggestedClassId = findBestTargetClass2027(
          classes2027,
          nextInfo.nextGradeKey,
          parsed.section
        );
        const duaSummary = getStudentDuaSummary(st);

        return {
          student: st,
          sourceClassName,
          sourceGradeLabel: parsed.gradeLabel,
          isConcluinte: nextInfo.isConcluinte,
          nextGradeKey: nextInfo.nextGradeKey,
          nextGradeLabel: nextInfo.nextGradeLabel,
          suggestedClassId,
          isDua: duaSummary.active,
          duaSummary: duaSummary.shortLabel,
          alreadyIn2027: alreadyProgressed2026Ids.has(st.id),
        };
      })
      .sort((a, b) => {
        const clsCmp = a.sourceClassName.localeCompare(b.sourceClassName, 'pt-BR');
        if (clsCmp !== 0) return clsCmp;
        return a.student.name.localeCompare(b.student.name, 'pt-BR');
      });
  }, [students2026, class2026ById, classes2027, alreadyProgressed2026Ids]);

  const [progSearch, setProgSearch] = useState('');
  const [progClassFilter, setProgClassFilter] = useState<string>('todas');
  const [progOnlyDua, setProgOnlyDua] = useState(false);
  const [selectedProgIds, setSelectedProgIds] = useState<Record<string, boolean>>({});
  const [targetClassOverrides, setTargetClassOverrides] = useState<Record<string, string>>({});
  const [isExecutingProgression, setIsExecutingProgression] = useState(false);

  // Inicializa seleção automática para estudantes pendentes sempre que progressionRows mudar
  useEffect(() => {
    setSelectedProgIds(prev => {
      const next: Record<string, boolean> = {};
      for (const row of progressionRows) {
        if (row.alreadyIn2027) {
          next[row.student.id] = false;
        } else if (prev[row.student.id] !== undefined) {
          next[row.student.id] = prev[row.student.id];
        } else {
          next[row.student.id] = true;
        }
      }
      return next;
    });
  }, [progressionRows]);

  const filteredProgressionRows = useMemo(() => {
    const q = normalizeText(progSearch);
    return progressionRows.filter(row => {
      if (progClassFilter !== 'todas' && row.sourceClassName !== progClassFilter) return false;
      if (progOnlyDua && !row.isDua) return false;
      if (!q) return true;
      return (
        normalizeText(row.student.name).includes(q) ||
        normalizeText(row.student.ra).includes(q) ||
        normalizeText(row.sourceClassName).includes(q) ||
        normalizeText(row.nextGradeLabel).includes(q)
      );
    });
  }, [progressionRows, progSearch, progClassFilter, progOnlyDua]);

  const sourceClassOptions2026 = useMemo(() => {
    const set = new Set<string>();
    progressionRows.forEach(r => set.add(r.sourceClassName));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [progressionRows]);

  const getEffectiveTargetClassId = (row: ProgressionSuggestion): string => {
    if (row.isConcluinte) return '';
    const override = targetClassOverrides[row.student.id];
    if (override !== undefined) return override;
    return row.suggestedClassId;
  };

  const selectedProgressionStats = useMemo(() => {
    let toPromote = 0;
    let toGraduate = 0;
    let missingClass = 0;
    let duaPreserved = 0;

    for (const row of progressionRows) {
      if (row.alreadyIn2027 || !selectedProgIds[row.student.id]) continue;
      if (row.isConcluinte) {
        toGraduate += 1;
      } else {
        const clsId = getEffectiveTargetClassId(row);
        if (!clsId) {
          missingClass += 1;
        } else {
          toPromote += 1;
          if (row.isDua) duaPreserved += 1;
        }
      }
    }
    return { toPromote, toGraduate, missingClass, duaPreserved };
  }, [progressionRows, selectedProgIds, targetClassOverrides]);

  const handleToggleAllFilteredProgression = (checked: boolean) => {
    setSelectedProgIds(prev => {
      const next = { ...prev };
      for (const row of filteredProgressionRows) {
        if (!row.alreadyIn2027) {
          next[row.student.id] = checked;
        }
      }
      return next;
    });
  };

  const handleExecuteProgression = async () => {
    if (is2027Archived) {
      showToast('O ano letivo 2027 está arquivado e não permite alterações.', 'erro');
      return;
    }

    const chosenRows = progressionRows.filter(
      row => !row.alreadyIn2027 && selectedProgIds[row.student.id]
    );
    if (chosenRows.length === 0) {
      showToast('Selecione ao menos um estudante ativo de 2026 para efetivar a progressão.', 'erro');
      return;
    }

    const class2027Map = new Map<string, SchoolClass>(classes2027.map(c => [c.id, c]));
    const rowsToPromote: { row: ProgressionSuggestion; targetClass: SchoolClass }[] = [];
    const rowsToGraduate: ProgressionSuggestion[] = [];
    let skippedNoClass = 0;

    for (const row of chosenRows) {
      if (row.isConcluinte) {
        rowsToGraduate.push(row);
      } else {
        const targetId = getEffectiveTargetClassId(row);
        const targetClass = targetId ? class2027Map.get(targetId) : undefined;
        if (!targetClass) {
          skippedNoClass += 1;
          continue;
        }
        rowsToPromote.push({ row, targetClass });
      }
    }

    if (rowsToPromote.length === 0 && rowsToGraduate.length === 0) {
      showToast(
        'Crie as turmas de destino em 2027 (ou vincule manualmente na tabela) antes de efetivar a progressão.',
        'erro',
        6000
      );
      return;
    }

    setIsExecutingProgression(true);
    try {
      const todayIso = getLocalTodayIso();
      let duaPreservedCount = 0;

      const created2027Students: Student[] = rowsToPromote.map(({ row, targetClass }, idx) => {
        const src = row.student;
        const isDua = hasStudentDua(src);
        const duaSummary = getStudentDuaSummary(src);
        if (isDua) duaPreservedCount += 1;

        const preservedDuaFactors = (src.vulnerabilityFactors || []).filter(f =>
          /dua|inclus[aã]o|paee|aee/i.test(String(f || ''))
        );

        return {
          id: `std-2027-${sanitizeSafeId(src.id)}-${idx}`,
          name: src.name,
          ra: src.ra,
          classId: targetClass.id,
          className: targetClass.name,
          tutor: '',
          guardianName: src.guardianName || '',
          guardianPhone: src.guardianPhone || '',
          guardianRelationship: src.guardianRelationship || 'Responsável',
          address: src.address || '',
          neighborhood: src.neighborhood || '',
          status: 'regular',
          riskLevel: 'baixo',
          totalSchoolDays: 1,
          totalAbsences: 0,
          consecutiveAbsences: 0,
          attendanceRate: 100,
          vulnerabilityFactors: preservedDuaFactors,
          duaEnabled: isDua ? true : undefined,
          duaNeeds: isDua ? src.duaNeeds || duaSummary.needsText || '' : '',
          duaTags: isDua ? (Array.isArray(src.duaTags) ? [...src.duaTags] : []) : [],
          lastAttendanceDate: todayIso,
          notes: '',
          schoolId,
          anoLetivo: 2027,
          promotedFromStudentId: src.id,
          promotedFromClassName: row.sourceClassName,
        };
      });

      if (created2027Students.length > 0) {
        const nextStudents2027 = [...students2027, ...created2027Students];
        storageService.setStudents(nextStudents2027, schoolId, 2027);
        await firestoreService.batchSaveStudents(created2027Students, schoolId, 2027);
        setStudents2027(nextStudents2027);
      }

      // Marca concluintes da 3ª Série em 2026 somente se 2026 não estiver arquivado
      let markedConcluintesIn2026 = 0;
      if (rowsToGraduate.length > 0 && !is2026Archived) {
        const gradIds = new Set(rowsToGraduate.map(r => r.student.id));
        const updatedGraduates: Student[] = [];
        const nextStudents2026 = students2026.map(st => {
          if (!gradIds.has(st.id)) return st;
          const updated: Student = {
            ...st,
            status: 'concluinte',
            graduatedAt: todayIso,
            schoolId,
            anoLetivo: 2026,
          };
          updatedGraduates.push(updated);
          return updated;
        });
        if (updatedGraduates.length > 0) {
          storageService.setStudents(nextStudents2026, schoolId, 2026);
          await firestoreService.batchSaveStudents(updatedGraduates, schoolId, 2026);
          setStudents2026(nextStudents2026);
          markedConcluintesIn2026 = updatedGraduates.length;
        }
      }

      void registrarAuditoria(
        'EFETIVOU_PROGRESSAO_2026_PARA_2027',
        'virada_ano_letivo',
        `${schoolId}_2027`,
        `Progressão 2026→2027 executada por ${currentUser.name}: ${created2027Students.length} estudante(s) rematriculado(s) em 2027 (${duaPreservedCount} DUA/PAEE preservado(s)), ${rowsToGraduate.length} concluinte(s) da 3ª Série (${
          is2026Archived
            ? '2026 arquivado — histórico preservado sem escrita'
            : `${markedConcluintesIn2026} marcado(s) como concluinte em 2026`
        }), ${ignoredTransferred2026Count} transferido(s) ignorado(s).`,
        { schoolId }
      );

      onDataChanged?.();

      const parts: string[] = [];
      if (created2027Students.length > 0) {
        parts.push(
          `${created2027Students.length} estudante(s) rematriculado(s) em 2027` +
            (duaPreservedCount > 0 ? ` (${duaPreservedCount} com DUA/PAEE mantido)` : '')
        );
      }
      if (rowsToGraduate.length > 0) {
        parts.push(
          is2026Archived
            ? `${rowsToGraduate.length} concluinte(s) da 3ª Série confirmado(s) no relatório (2026 está arquivado)`
            : `${markedConcluintesIn2026} concluinte(s) da 3ª Série encerrado(s)`
        );
      }
      if (skippedNoClass > 0) {
        parts.push(`${skippedNoClass} aguardando definição de turma 2027`);
      }

      showToast(`Progressão concluída: ${parts.join(' • ')}.`, 'sucesso', 7000);
    } catch (err: any) {
      showToast(err?.message || 'Erro ao efetivar progressão 2026 → 2027.', 'erro');
    } finally {
      setIsExecutingProgression(false);
    }
  };

  // =========================================================================
  // MODAL 3: IMPORTAÇÃO DIRETA DE INGRESSANTES 2027 (.XLSX / .CSV)
  // =========================================================================
  const incomingFileInputRef = useRef<HTMLInputElement | null>(null);
  const [incomingPreviewRows, setIncomingPreviewRows] = useState<ParsedIncomingStudentRow[] | null>(
    null
  );
  const [incomingFileName, setIncomingFileName] = useState('');
  const [defaultIncomingClassId, setDefaultIncomingClassId] = useState('');
  const [isImportingIncoming, setIsImportingIncoming] = useState(false);

  const handleDownloadIncomingTemplate = () => {
    const sampleClass6 =
      classes2027.find(c => extractGradeAndSection(c.grade, c.name).gradeKey === '6ef')?.name ||
      '6º Ano A';
    const sampleClass1 =
      classes2027.find(c => extractGradeAndSection(c.grade, c.name).gradeKey === '1em')?.name ||
      '1ª Série A';

    const sampleRows = [
      {
        Nome: 'Lucas Gabriel Ferreira',
        RA: '000123456789SP',
        'Turma 2027': sampleClass6,
        Responsavel: 'Patrícia Ferreira',
        Telefone: '(11) 98765-4321',
        Parentesco: 'Mãe',
        'DUA (Sim/Nao)': 'Não',
        'Necessidades DUA': '',
      },
      {
        Nome: 'Beatriz Oliveira Santos',
        RA: '000987654321SP',
        'Turma 2027': sampleClass1,
        Responsavel: 'Marcos Santos',
        Telefone: '(11) 91234-5678',
        Parentesco: 'Pai',
        'DUA (Sim/Nao)': 'Sim',
        'Necessidades DUA': 'Tempo estendido em provas; Assento prioritário',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Ingressantes_2027');
    XLSX.writeFile(wb, 'modelo_ingressantes_2027.xlsx');
  };

  const handleIncomingFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (classes2027.length === 0) {
      showToast(
        'Crie ou clone as turmas de 2027 primeiro para vincular os estudantes ingressantes.',
        'erro',
        5500
      );
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
        defval: '',
      });

      if (!rawRows || rawRows.length === 0) {
        showToast('A planilha está vazia. Utilize o modelo oficial (.xlsx).', 'erro');
        return;
      }

      const existingRas2027 = new Set(
        students2027.map(s => normalizeText(s.ra)).filter(Boolean)
      );
      const classByNormName = new Map<string, SchoolClass>();
      classes2027.forEach(c => classByNormName.set(normalizeText(c.name), c));

      const preferredDefault =
        classes2027.find(c => extractGradeAndSection(c.grade, c.name).gradeKey === '6ef')?.id ||
        classes2027[0]?.id ||
        '';
      setDefaultIncomingClassId(preferredDefault);

      const parsed: ParsedIncomingStudentRow[] = [];
      rawRows.forEach((row, index) => {
        const mapped: Record<string, string> = {};
        Object.entries(row).forEach(([k, v]) => {
          mapped[normalizeHeaderKey(k)] = String(v ?? '').trim();
        });

        const name =
          mapped.nome || mapped.nomecompleto || mapped.estudante || mapped.aluno || '';
        if (!name) return;

        const ra = mapped.ra || mapped.registroaluno || mapped.matricula || '';
        const rawClassName =
          mapped.turma2027 || mapped.turma || mapped.serie || mapped.classe || '';
        const matchedClass =
          classByNormName.get(normalizeText(rawClassName)) ||
          classes2027.find(
            c =>
              rawClassName &&
              normalizeText(c.name).includes(normalizeText(rawClassName))
          );

        const guardianName =
          mapped.responsavel || mapped.nomeresponsavel || mapped.mae || mapped.pai || '';
        const guardianPhone =
          mapped.telefone || mapped.whatsapp || mapped.celular || mapped.contato || '';
        const guardianRelationship = mapped.parentesco || 'Responsável';
        const duaNeeds =
          mapped.necessidadesdua || mapped.adaptacoesdua || mapped.duaobservacoes || '';
        const duaEnabled =
          parseBooleanFlag(mapped.duasimnao || mapped.dua || mapped.educacaoespecial || '') ||
          duaNeeds.length > 0;

        const alreadyExistsIn2027 = Boolean(ra && existingRas2027.has(normalizeText(ra)));
        let warning: string | undefined;
        if (alreadyExistsIn2027) {
          warning = 'RA já matriculado em 2027 (será ignorado)';
        } else if (!matchedClass) {
          warning = 'Turma não encontrada — usará a turma padrão selecionada acima';
        }

        parsed.push({
          rowNumber: index + 2,
          name,
          ra,
          rawClassName,
          matchedClassId: matchedClass?.id || '',
          guardianName,
          guardianPhone,
          guardianRelationship,
          duaEnabled,
          duaNeeds,
          alreadyExistsIn2027,
          warning,
        });
      });

      if (parsed.length === 0) {
        showToast('Nenhum estudante válido encontrado na planilha.', 'erro');
        return;
      }

      setIncomingFileName(file.name);
      setIncomingPreviewRows(parsed);
    } catch (err: any) {
      showToast(err?.message || 'Não foi possível ler o arquivo de ingressantes.', 'erro');
    }
  };

  const handleConfirmIncomingImport = async () => {
    if (!incomingPreviewRows || is2027Archived) return;
    const importable = incomingPreviewRows.filter(r => !r.alreadyExistsIn2027);
    if (importable.length === 0) {
      showToast('Todos os estudantes da planilha já estão matriculados em 2027.', 'erro');
      return;
    }

    const classMap = new Map<string, SchoolClass>(classes2027.map(c => [c.id, c]));
    const fallbackClass = classMap.get(defaultIncomingClassId);
    const missingAnyClass = importable.some(r => !r.matchedClassId && !fallbackClass);
    if (missingAnyClass) {
      showToast('Selecione uma turma padrão de 2027 para os estudantes sem turma correspondente.', 'erro');
      return;
    }

    setIsImportingIncoming(true);
    try {
      const todayIso = getLocalTodayIso();
      const created: Student[] = importable.map((row, idx) => {
        const cls = classMap.get(row.matchedClassId) || fallbackClass!;
        return {
          id: `std-2027-ing-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          name: row.name,
          ra: row.ra || `2027-${Date.now().toString().slice(-5)}-${idx + 1}`,
          classId: cls.id,
          className: cls.name,
          tutor: '',
          guardianName: row.guardianName,
          guardianPhone: row.guardianPhone,
          guardianRelationship: row.guardianRelationship || 'Responsável',
          address: '',
          neighborhood: '',
          status: 'regular',
          riskLevel: 'baixo',
          totalSchoolDays: 1,
          totalAbsences: 0,
          consecutiveAbsences: 0,
          attendanceRate: 100,
          vulnerabilityFactors: [],
          duaEnabled: row.duaEnabled ? true : undefined,
          duaNeeds: row.duaEnabled ? row.duaNeeds : '',
          duaTags: [],
          lastAttendanceDate: todayIso,
          notes: '',
          schoolId,
          anoLetivo: 2027,
        };
      });

      const nextStudents2027 = [...students2027, ...created];
      storageService.setStudents(nextStudents2027, schoolId, 2027);
      await firestoreService.batchSaveStudents(created, schoolId, 2027);

      const duaCount = created.filter(s => s.duaEnabled).length;
      void registrarAuditoria(
        'IMPORTOU_INGRESSANTES_2027',
        'virada_ano_letivo',
        `${schoolId}_2027`,
        `Importação de ${created.length} ingressante(s) em 2027 (${incomingFileName})${
          duaCount > 0 ? `, sendo ${duaCount} DUA/PAEE` : ''
        }.`,
        { schoolId }
      );

      setStudents2027(nextStudents2027);
      setIncomingPreviewRows(null);
      setIncomingFileName('');
      onDataChanged?.();
      showToast(
        `${created.length} estudante(s) ingressante(s) matriculado(s) em 2027!`,
        'sucesso',
        5500
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao importar ingressantes em 2027.', 'erro');
    } finally {
      setIsImportingIncoming(false);
    }
  };

  const activeStudents2027Count = useMemo(
    () => students2027.filter(s => s.status !== 'transferido' && s.status !== 'concluinte').length,
    [students2027]
  );

  const activeStudents2026Count = useMemo(
    () => students2026.filter(s => s.status !== 'transferido').length,
    [students2026]
  );

  const pendingProgressionCount = useMemo(
    () => progressionRows.filter(r => !r.alreadyIn2027).length,
    [progressionRows]
  );

  const handleConfirmPurgeAllStudents2027 = async () => {
    if (!canPurge2027Students || is2027Archived) {
      showToast('Ação restrita à Direção/Admin com o ano letivo 2027 aberto.', 'erro');
      return;
    }
    setIsPurging2027Students(true);
    try {
      const previousCount = students2027.length;
      const result = await firestoreService.purgeStudentsByAcademicYear(schoolId, 2027);
      const localCleared = storageService.clearStudentsForAcademicYear(schoolId, 2027);
      const totalRemoved = Math.max(result.deletedCount, localCleared, previousCount);

      await registrarAuditoria(
        'EXCLUIU_TODOS_ALUNOS_2027',
        'virada_ano_letivo',
        `${schoolId}_2027`,
        `Excluiu definitivamente ${totalRemoved} estudante(s) do ano letivo 2027 na unidade ${school.name} (2026 preservado integralmente). Operador: ${currentUser.name}.`,
        { schoolId }
      );

      setStudents2027([]);
      setShowPurge2027Confirm(false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('sigaescola-data-synced', {
            detail: { scope: 'students', academicYear: 2027 },
          })
        );
      }
      onDataChanged?.();
      showToast(
        totalRemoved > 0
          ? `${totalRemoved} estudante(s) de 2027 excluído(s). Ano letivo 2027 zerado (2026 intacto).`
          : 'Nenhum estudante de 2027 encontrado. Ano letivo 2027 zerado (2026 intacto).',
        'sucesso',
        6000
      );
    } catch (err: any) {
      showToast(err?.message || 'Erro ao excluir estudantes de 2027.', 'erro');
    } finally {
      setIsPurging2027Students(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
      {/* Cabeçalho */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 border-b border-slate-100">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <GraduationCap className="w-5 h-5 text-indigo-600" />
            Turmas &amp; Progressão de Estudantes (2026 → 2027)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Clone ou crie turmas para 2027, rematricule estudantes com continuidade DUA/PAEE preservando 2026 e importe novos ingressantes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSubPanel('turmas_2027')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
              subPanel === 'turmas_2027'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            Turmas 2027 ({classes2027.length})
          </button>
          <button
            type="button"
            onClick={() => setSubPanel('progressao_2026_2027')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
              subPanel === 'progressao_2026_2027'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <ArrowRight className="w-3.5 h-3.5" />
            Progressão 2026 → 2027 ({pendingProgressionCount} pendentes)
          </button>
        </div>
      </div>

      {/* Barra de Atalhos Rápidos */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 border border-slate-200/70 rounded-xl px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
          <span>
            <strong className="text-slate-900">{classes2027.length}</strong> turma(s) em 2027
          </span>
          <span className="text-slate-300">•</span>
          <span>
            <strong className="text-slate-900">{activeStudents2027Count}</strong> estudante(s) matriculado(s) em 2027
          </span>
          {isHydrating && (
            <span className="text-[11px] text-indigo-600 font-medium">Sincronizando nuvem...</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={incomingFileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleIncomingFileSelected}
            className="hidden"
          />
          <button
            type="button"
            onClick={handleDownloadIncomingTemplate}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 transition-colors"
            title="Baixar modelo Excel para novos ingressantes (6º Ano / 1ª Série)"
          >
            <Download className="w-3.5 h-3.5" />
            Modelo Ingressantes
          </button>
          <button
            type="button"
            disabled={is2027Archived}
            onClick={() => incomingFileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            Importar Ingressantes 2027 (.xlsx/.csv)
          </button>
          {canPurge2027Students && (
            <button
              type="button"
              disabled={is2027Archived || isPurging2027Students || students2027.length === 0}
              onClick={() => setShowPurge2027Confirm(prev => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-rose-200 text-rose-700 hover:bg-rose-50 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              title={
                students2027.length === 0
                  ? 'O ano letivo 2027 já está com 0 estudantes'
                  : `Excluir os ${students2027.length} estudante(s) vinculados a 2027 nesta escola (2026 intacto)`
              }
            >
              <Trash2 className="w-3.5 h-3.5" />
              Excluir Todos os Alunos de 2027 ({students2027.length})
            </button>
          )}
        </div>
      </div>

      {/* Confirmação inline segura para limpeza definitiva dos estudantes de 2027 */}
      {canPurge2027Students && showPurge2027Confirm && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5 text-xs text-rose-950">
              <p className="font-bold">
                Confirmar exclusão definitiva de {students2027.length} estudante(s) de 2027 em {school.name}?
              </p>
              <p className="text-rose-800">
                Apenas os registros vinculados ao ano letivo <strong>2027</strong> serão removidos
                {isDemoModeActive() ? ' da memória de simulação.' : ' do Firestore e do cache local, com protocolo em audit_logs.'}{' '}
                Todos os estudantes e o histórico de <strong>2026 permanecerão intactos</strong>.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isPurging2027Students}
              onClick={() => setShowPurge2027Confirm(false)}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={isPurging2027Students}
              onClick={handleConfirmPurgeAllStudents2027}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {isPurging2027Students ? 'Excluindo...' : 'Confirmar Exclusão (2027)'}
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-PAINEL 1: TURMAS 2027 (CRIAR / CLONAR DE 2026)                */}
      {/* ================================================================= */}
      {subPanel === 'turmas_2027' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-600">
              Estruture as turmas de 2027 antes de executar a rematrícula interna ou importar os ingressantes do 6º Ano / 1ª Série.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={is2027Archived || classes2026.length === 0}
                onClick={openCloneClassesModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 transition-colors"
              >
                <Copy className="w-3.5 h-3.5" />
                Clonar Turmas de 2026 ({classes2026.length})
              </button>
              <button
                type="button"
                disabled={is2027Archived}
                onClick={() => setIsNewClassModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Nova Turma 2027
              </button>
            </div>
          </div>

          {classes2027.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-8 text-center space-y-3">
              <Building2 className="w-8 h-8 text-slate-400 mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-slate-800">
                  Nenhuma turma cadastrada em 2027 ainda
                </p>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Clone a estrutura de salas de 2026 em um clique (ajustando turno e capacidade) ou cadastre novas turmas manualmente.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {classes2026.length > 0 && (
                  <button
                    type="button"
                    disabled={is2027Archived}
                    onClick={openCloneClassesModal}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 transition-colors"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Clonar {classes2026.length} Turma(s) de 2026
                  </button>
                )}
                <button
                  type="button"
                  disabled={is2027Archived}
                  onClick={() => setIsNewClassModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Criar Turma Manualmente
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {classes2027.map(cls => {
                const counts = studentCountsByClass2027.get(cls.id) || { total: 0, dua: 0 };
                return (
                  <div
                    key={cls.id}
                    className="rounded-xl border border-slate-200 p-3.5 bg-white hover:border-indigo-200 transition-colors flex flex-col justify-between gap-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900">{cls.name}</p>
                        <p className="text-[11px] text-slate-500">
                          {cls.grade} • {normalizeShift(cls.shift)}
                          {cls.room ? ` • Sala ${cls.room}` : ''}
                        </p>
                      </div>
                      {!is2027Archived && (
                        <button
                          type="button"
                          onClick={() => handleDeleteClass2027(cls)}
                          className="p-1 text-slate-400 hover:text-rose-600 rounded-md hover:bg-rose-50 transition-colors"
                          title="Excluir turma vazia de 2027"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px] pt-2 border-t border-slate-100">
                      <span className="text-slate-600 font-medium inline-flex items-center gap-1">
                        <Users className="w-3.5 h-3.5 text-indigo-500" />
                        {counts.total} / {cls.totalStudents || 35} vagas
                      </span>
                      {counts.dua > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 border border-violet-200 font-semibold">
                          <HeartHandshake className="w-3 h-3" />
                          {counts.dua} DUA
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-PAINEL 2: PROGRESSÃO DE SÉRIE (2026 -> 2027)                  */}
      {/* ================================================================= */}
      {subPanel === 'progressao_2026_2027' && (
        <div className="space-y-4">
          {/* Resumo da Progressão */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
              <p className="text-[11px] font-medium text-slate-500">Ativos em 2026</p>
              <p className="text-lg font-bold text-slate-900 mt-0.5">{activeStudents2026Count}</p>
              <p className="text-[11px] text-slate-500">
                {ignoredTransferred2026Count} transferido(s) ignorado(s)
              </p>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
              <p className="text-[11px] font-medium text-indigo-700">Selecionados p/ 2027</p>
              <p className="text-lg font-bold text-indigo-900 mt-0.5">
                {selectedProgressionStats.toPromote}
              </p>
              <p className="text-[11px] text-indigo-700/80">
                {selectedProgressionStats.duaPreserved} com DUA/PAEE preservado
              </p>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3">
              <p className="text-[11px] font-medium text-emerald-700">Concluintes (3ª Série)</p>
              <p className="text-lg font-bold text-emerald-900 mt-0.5">
                {selectedProgressionStats.toGraduate}
              </p>
              <p className="text-[11px] text-emerald-700/80">
                Marcados automaticamente como concluinte
              </p>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3">
              <p className="text-[11px] font-medium text-amber-800">Sem Turma 2027 Definida</p>
              <p className="text-lg font-bold text-amber-900 mt-0.5">
                {selectedProgressionStats.missingClass}
              </p>
              <p className="text-[11px] text-amber-800/80">
                {classes2027.length === 0
                  ? 'Crie/clone turmas em 2027 primeiro'
                  : 'Selecione a turma na coluna destino'}
              </p>
            </div>
          </div>

          {classes2027.length === 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-900">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Nenhuma turma de 2027 encontrada. Clone as turmas de 2026 para preencher os destinos automaticamente.
                </span>
              </div>
              <button
                type="button"
                onClick={openCloneClassesModal}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 shrink-0"
              >
                Clonar Turmas de 2026
              </button>
            </div>
          )}

          {/* Filtros e Ação Principal */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={progSearch}
                  onChange={e => setProgSearch(e.target.value)}
                  placeholder="Buscar estudante ou RA..."
                  className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 w-52"
                />
              </div>

              <select
                value={progClassFilter}
                onChange={e => setProgClassFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="todas">Todas as turmas 2026</option>
                {sourceClassOptions2026.map(name => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setProgOnlyDua(prev => !prev)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  progOnlyDua
                    ? 'bg-violet-600 text-white border-violet-600'
                    : 'bg-white text-violet-700 border-violet-200 hover:bg-violet-50'
                }`}
              >
                <HeartHandshake className="w-3.5 h-3.5" />
                Somente DUA / PAEE
              </button>

              <button
                type="button"
                onClick={() => handleToggleAllFilteredProgression(true)}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                Marcar pendentes
              </button>
              <button
                type="button"
                onClick={() => handleToggleAllFilteredProgression(false)}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                Desmarcar
              </button>
            </div>

            <button
              type="button"
              disabled={
                isExecutingProgression ||
                is2027Archived ||
                (selectedProgressionStats.toPromote === 0 &&
                  selectedProgressionStats.toGraduate === 0)
              }
              onClick={handleExecuteProgression}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {isExecutingProgression
                ? 'Efetivando Progressão...'
                : `Efetivar Progressão (${
                    selectedProgressionStats.toPromote + selectedProgressionStats.toGraduate
                  })`}
            </button>
          </div>

          {/* Tabela de Revisão da Progressão */}
          <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-[420px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0 z-10">
                <tr>
                  <th className="px-3 py-2.5 w-9"></th>
                  <th className="px-3 py-2.5 font-semibold">Estudante (2026)</th>
                  <th className="px-3 py-2.5 font-semibold">Turma 2026</th>
                  <th className="px-3 py-2.5 font-semibold">Progressão Sugerida</th>
                  <th className="px-3 py-2.5 font-semibold">Turma Destino 2027</th>
                  <th className="px-3 py-2.5 font-semibold">Continuidade</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredProgressionRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      Nenhum estudante encontrado com os filtros aplicados.
                    </td>
                  </tr>
                ) : (
                  filteredProgressionRows.map(row => {
                    const checked = Boolean(selectedProgIds[row.student.id]);
                    const targetClassId = getEffectiveTargetClassId(row);
                    return (
                      <tr
                        key={row.student.id}
                        className={
                          row.alreadyIn2027
                            ? 'bg-slate-50/80 text-slate-400'
                            : checked
                            ? 'bg-white hover:bg-indigo-50/20'
                            : 'bg-slate-50/40 text-slate-500'
                        }
                      >
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            disabled={row.alreadyIn2027}
                            onClick={() =>
                              setSelectedProgIds(prev => ({
                                ...prev,
                                [row.student.id]: !prev[row.student.id],
                              }))
                            }
                            className="text-indigo-600 disabled:text-slate-300"
                            title={
                              row.alreadyIn2027
                                ? 'Já processado em 2027'
                                : 'Desmarque caso o estudante tenha se transferido no fim de 2026'
                            }
                          >
                            {checked ? (
                              <CheckSquare className="w-4 h-4" />
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-slate-900">{row.student.name}</div>
                          <div className="text-[11px] text-slate-500">
                            RA: {row.student.ra || '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-medium text-slate-700">
                          {row.sourceClassName}
                        </td>
                        <td className="px-3 py-2.5">
                          {row.isConcluinte ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <GraduationCap className="w-3 h-3" />
                              Concluinte EM
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-indigo-700 font-semibold">
                              <span>{row.sourceGradeLabel}</span>
                              <ArrowRight className="w-3 h-3 text-slate-400" />
                              <span>{row.nextGradeLabel}</span>
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          {row.alreadyIn2027 ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {row.student.status === 'concluinte'
                                ? 'Concluinte registrado'
                                : 'Já rematriculado em 2027'}
                            </span>
                          ) : row.isConcluinte ? (
                            <span className="text-[11px] text-slate-500">
                              Encerramento do Ensino Médio
                            </span>
                          ) : (
                            <select
                              value={targetClassId}
                              disabled={!checked}
                              onChange={e =>
                                setTargetClassOverrides(prev => ({
                                  ...prev,
                                  [row.student.id]: e.target.value,
                                }))
                              }
                              className={`px-2 py-1 text-xs rounded-lg border bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                                !targetClassId && checked
                                  ? 'border-amber-300 text-amber-800 bg-amber-50/60'
                                  : 'border-slate-200 text-slate-700'
                              }`}
                            >
                              <option value="">Selecionar turma 2027...</option>
                              {classes2027.map(cls => (
                                <option key={cls.id} value={cls.id}>
                                  {cls.name} ({normalizeShift(cls.shift)})
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          {row.isDua ? (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-violet-50 text-violet-700 border border-violet-200"
                              title={row.duaSummary || 'Sinalização DUA / PAEE mantida em 2027'}
                            >
                              <HeartHandshake className="w-3 h-3" />
                              DUA / PAEE mantido
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400">Regular</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: CLONAR TURMAS DE 2026 PARA 2027                            */}
      {/* ================================================================= */}
      {isCloneModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-3xl w-full p-5 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Copy className="w-4 h-4 text-indigo-600" />
                  Clonar Estrutura de Turmas (2026 → 2027)
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Ajuste nome, série, turno, sala ou capacidade antes de criar as turmas no ciclo 2027.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsCloneModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-auto border border-slate-200 rounded-xl flex-1">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 w-9"></th>
                    <th className="px-3 py-2 font-semibold">Turma 2027</th>
                    <th className="px-3 py-2 font-semibold">Série / Etapa</th>
                    <th className="px-3 py-2 font-semibold">Turno</th>
                    <th className="px-3 py-2 font-semibold w-24">Capacidade</th>
                    <th className="px-3 py-2 font-semibold w-24">Sala</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cloneDrafts.map((draft, idx) => (
                    <tr
                      key={draft.sourceId}
                      className={draft.alreadyExists ? 'bg-slate-50 text-slate-400' : 'bg-white'}
                    >
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          disabled={draft.alreadyExists}
                          checked={draft.selected}
                          onChange={e =>
                            setCloneDrafts(prev =>
                              prev.map((d, i) =>
                                i === idx ? { ...d, selected: e.target.checked } : d
                              )
                            )
                          }
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          disabled={draft.alreadyExists}
                          value={draft.name}
                          onChange={e =>
                            setCloneDrafts(prev =>
                              prev.map((d, i) => (i === idx ? { ...d, name: e.target.value } : d))
                            )
                          }
                          className="w-full px-2 py-1 text-xs rounded border border-slate-200 disabled:bg-slate-100"
                        />
                        {draft.alreadyExists && (
                          <span className="text-[10px] text-emerald-700 font-semibold">
                            Já existe em 2027
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          disabled={draft.alreadyExists}
                          value={draft.grade}
                          onChange={e =>
                            setCloneDrafts(prev =>
                              prev.map((d, i) => (i === idx ? { ...d, grade: e.target.value } : d))
                            )
                          }
                          className="w-full px-2 py-1 text-xs rounded border border-slate-200 disabled:bg-slate-100"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <select
                          disabled={draft.alreadyExists}
                          value={draft.shift}
                          onChange={e =>
                            setCloneDrafts(prev =>
                              prev.map((d, i) =>
                                i === idx ? { ...d, shift: e.target.value as NormalizedShift } : d
                              )
                            )
                          }
                          className="px-2 py-1 text-xs rounded border border-slate-200 bg-white disabled:bg-slate-100"
                        >
                          {SHIFT_OPTIONS.map(opt => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="number"
                          min={1}
                          max={60}
                          disabled={draft.alreadyExists}
                          value={draft.totalStudents}
                          onChange={e =>
                            setCloneDrafts(prev =>
                              prev.map((d, i) =>
                                i === idx
                                  ? { ...d, totalStudents: Number(e.target.value) || 35 }
                                  : d
                              )
                            )
                          }
                          className="w-full px-2 py-1 text-xs rounded border border-slate-200 disabled:bg-slate-100"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          disabled={draft.alreadyExists}
                          value={draft.room}
                          placeholder="Ex: 04"
                          onChange={e =>
                            setCloneDrafts(prev =>
                              prev.map((d, i) => (i === idx ? { ...d, room: e.target.value } : d))
                            )
                          }
                          className="w-full px-2 py-1 text-xs rounded border border-slate-200 disabled:bg-slate-100"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <span className="text-xs text-slate-500">
                <strong>{cloneDrafts.filter(d => d.selected).length}</strong> turma(s) selecionada(s) para 2027.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsCloneModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={isSavingClone || cloneDrafts.filter(d => d.selected).length === 0}
                  onClick={handleConfirmCloneClasses}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" />
                  {isSavingClone ? 'Clonando...' : 'Criar Turmas em 2027'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: NOVA TURMA 2027                                            */}
      {/* ================================================================= */}
      {isNewClassModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveNewClass2027}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900">Nova Turma — Ano Letivo 2027</h4>
                <p className="text-xs text-slate-500">
                  Cadastrada exclusivamente no ambiente de 2027.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsNewClassModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Nome da Turma *
                </label>
                <input
                  type="text"
                  required
                  value={newClassName}
                  onChange={e => setNewClassName(e.target.value)}
                  placeholder="Ex: 6º Ano C ou 1ª Série B"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Série / Etapa
                </label>
                <select
                  value={newClassGrade}
                  onChange={e => setNewClassGrade(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {GRADE_OPTIONS.map(opt => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Turno</label>
                <select
                  value={newClassShift}
                  onChange={e => setNewClassShift(e.target.value as NormalizedShift)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {SHIFT_OPTIONS.map(opt => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Capacidade de Vagas
                </label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={newClassCapacity}
                  onChange={e => setNewClassCapacity(Number(e.target.value) || 35)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Sala (opcional)
                </label>
                <input
                  type="text"
                  value={newClassRoom}
                  onChange={e => setNewClassRoom(e.target.value)}
                  placeholder="Ex: Sala 06"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsNewClassModalOpen(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSavingNewClass}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                {isSavingNewClass ? 'Salvando...' : 'Criar Turma em 2027'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL: PRÉ-VISUALIZAÇÃO DE INGRESSANTES 2027 (.XLSX / .CSV)       */}
      {/* ================================================================= */}
      {incomingPreviewRows && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-3xl w-full p-5 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900">
                    Importar Ingressantes 2027 ({incomingPreviewRows.length} linha(s))
                  </h4>
                  <p className="text-xs text-slate-500">{incomingFileName}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIncomingPreviewRows(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
              <span className="font-semibold text-slate-700">
                Turma padrão (quando não identificada na planilha):
              </span>
              <select
                value={defaultIncomingClassId}
                onChange={e => setDefaultIncomingClassId(e.target.value)}
                className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs text-slate-700"
              >
                {classes2027.map(cls => (
                  <option key={cls.id} value={cls.id}>
                    {cls.name} ({normalizeShift(cls.shift)})
                  </option>
                ))}
              </select>
            </div>

            <div className="overflow-auto border border-slate-200 rounded-xl flex-1">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Estudante</th>
                    <th className="px-3 py-2 font-semibold">RA</th>
                    <th className="px-3 py-2 font-semibold">Turma 2027</th>
                    <th className="px-3 py-2 font-semibold">Responsável</th>
                    <th className="px-3 py-2 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {incomingPreviewRows.map(row => {
                    const resolvedClassName =
                      classes2027.find(c => c.id === row.matchedClassId)?.name ||
                      classes2027.find(c => c.id === defaultIncomingClassId)?.name ||
                      '—';
                    return (
                      <tr
                        key={row.rowNumber}
                        className={
                          row.alreadyExistsIn2027
                            ? 'bg-slate-50 text-slate-400'
                            : row.warning
                            ? 'bg-amber-50/60'
                            : 'bg-white'
                        }
                      >
                        <td className="px-3 py-2 font-medium text-slate-900">
                          {row.name}
                          {row.duaEnabled && (
                            <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-violet-100 text-violet-700 font-semibold">
                              DUA
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">{row.ra || 'Automático'}</td>
                        <td className="px-3 py-2 font-medium text-indigo-700">
                          {resolvedClassName}
                        </td>
                        <td className="px-3 py-2">
                          {row.guardianName || '—'}
                          {row.guardianPhone ? ` • ${row.guardianPhone}` : ''}
                        </td>
                        <td className="px-3 py-2">
                          {row.warning ? (
                            <span className="text-[11px] font-medium text-amber-700">
                              {row.warning}
                            </span>
                          ) : (
                            <span className="text-[11px] font-semibold text-emerald-700">
                              Pronto
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <span className="text-xs text-slate-500">
                Serão matriculados{' '}
                <strong>{incomingPreviewRows.filter(r => !r.alreadyExistsIn2027).length}</strong>{' '}
                estudante(s) em 2027.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIncomingPreviewRows(null)}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={
                    isImportingIncoming ||
                    incomingPreviewRows.filter(r => !r.alreadyExistsIn2027).length === 0
                  }
                  onClick={handleConfirmIncomingImport}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {isImportingIncoming ? 'Importando...' : 'Confirmar Ingressantes em 2027'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
