// Prefetch silencioso e deduplicado para chunks carregados via React.lazy.
// Dispara no hover/focus de botões e cards para que a navegação seja instantânea.

const prefetchedKeys = new Set<string>();

function prefetchOnce(key: string, loader: () => Promise<unknown>): void {
  if (prefetchedKeys.has(key)) return;
  prefetchedKeys.add(key);
  loader().catch(() => {
    prefetchedKeys.delete(key);
  });
}

export const modulePrefetch = {
  chamada: () => prefetchOnce('chamada', () => import('../components/RealTimeAttendance')),
  portaria: () => prefetchOnce('portaria', () => import('../components/GatePassManager')),
  ausencias: () => prefetchOnce('ausencias', () => import('../components/TeacherAbsenceView')),
  turmas: () => prefetchOnce('turmas', () => import('../components/ClassesManager')),
  alertas: () => prefetchOnce('alertas', () => import('../components/AlertsManager')),
  casos: () => prefetchOnce('casos', () => import('../components/InterventionsManager')),
  ocorrencias: () => prefetchOnce('ocorrencias', () => import('../components/OcorrenciasManager')),
  tablets: () => prefetchOnce('tablets', () => import('../components/TabletsManager')),
  grade_calendario: () =>
    prefetchOnce('grade_calendario', () => import('../components/CurriculumCalendarModule')),
  planejamento: () =>
    prefetchOnce('planejamento', () => import('../components/PlanningModule')),
  agenda_docente: () =>
    prefetchOnce('agenda_docente', () => import('../components/TeacherAgendaModule')),
  sintese_bimestral: () =>
    prefetchOnce('sintese_bimestral', () => import('../components/BimesterSynthesisModule')),
  tutoria: () =>
    prefetchOnce('tutoria', () => import('../components/TutoriaModule')),
  educacao_especial: () =>
    prefetchOnce('educacao_especial', () => import('../components/EducacaoEspecialModule')),
  relatorios: () => prefetchOnce('relatorios', () => import('../components/MonthlyReport')),
  system_manager: () =>
    prefetchOnce('system_manager', () => import('../components/SystemConfigManager')),
  // Sub-módulos da Grade Curricular & Calendário
  grade_por_turma: () =>
    prefetchOnce('grade_por_turma', () => import('../components/TimetableByClassTab')),
  grade_por_professor: () =>
    prefetchOnce('grade_por_professor', () => import('../components/TimetableByTeacherTab')),
  grade_matriz: () =>
    prefetchOnce('grade_matriz', () => import('../components/TimetableCurriculumMatrixTab')),
  grade_equipe: () =>
    prefetchOnce('grade_equipe', () => import('../components/TimetableTeamTab')),
  grade_criterios: () =>
    prefetchOnce('grade_criterios', () => import('../components/TimetableCriteriaTab')),
  grade_auditoria: () =>
    prefetchOnce('grade_auditoria', () => import('../components/TimetableAuditAndPanels')),
  grade_paineis: () =>
    prefetchOnce('grade_paineis', () => import('../components/TimetableAuditAndPanels')),
  grade_substituicoes: () =>
    prefetchOnce('grade_substituicoes', () => import('../components/TimetableSubstitutionsTab')),
  grade_calendario_tab: () =>
    prefetchOnce('grade_calendario_tab', () => import('../components/SchoolCalendarPanel')),
};

export function prefetchMainModule(moduleId: string): void {
  switch (moduleId) {
    case 'ocorrencias':
      modulePrefetch.ocorrencias();
      break;
    case 'tablets':
      modulePrefetch.tablets();
      break;
    case 'grade_calendario':
      modulePrefetch.grade_calendario();
      break;
    case 'planejamento':
      modulePrefetch.planejamento();
      break;
    case 'agenda_docente':
      modulePrefetch.agenda_docente();
      break;
    case 'sintese_bimestral':
      modulePrefetch.sintese_bimestral();
      break;
    case 'tutoria':
      modulePrefetch.tutoria();
      break;
    case 'educacao_especial':
      modulePrefetch.educacao_especial();
      break;
    case 'relatorios':
      modulePrefetch.relatorios();
      break;
    case 'system_manager':
      modulePrefetch.system_manager();
      break;
    case 'chamada':
      modulePrefetch.chamada();
      break;
    case 'portaria':
      modulePrefetch.portaria();
      break;
    default:
      break;
  }
}
