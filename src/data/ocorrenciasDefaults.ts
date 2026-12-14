export interface HorarioAula {
  id: string;
  nome: string;
  inicio: string;
  fim: string;
  tipo: 'aula' | 'intervalo';
}

export const GRADE_HORARIOS_PADRAO: HorarioAula[] = [
  { id: '1', nome: '1ª Aula', inicio: '07:00', fim: '07:45', tipo: 'aula' },
  { id: '2', nome: '2ª Aula', inicio: '07:45', fim: '08:30', tipo: 'aula' },
  { id: '3', nome: '3ª Aula', inicio: '08:30', fim: '09:15', tipo: 'aula' },
  { id: '4', nome: 'Intervalo / Recreio Manhã', inicio: '09:15', fim: '09:35', tipo: 'intervalo' },
  { id: '5', nome: '4ª Aula', inicio: '09:35', fim: '10:20', tipo: 'aula' },
  { id: '6', nome: '5ª Aula', inicio: '10:20', fim: '11:05', tipo: 'aula' },
  { id: '7', nome: '6ª Aula', inicio: '11:05', fim: '11:50', tipo: 'aula' },
  { id: '8', nome: 'Almoço / Intervalo Intermediário', inicio: '11:50', fim: '12:40', tipo: 'intervalo' },
  { id: '9', nome: '7ª Aula', inicio: '12:40', fim: '13:25', tipo: 'aula' },
  { id: '10', nome: '8ª Aula', inicio: '13:25', fim: '14:10', tipo: 'aula' },
  { id: '11', nome: '9ª Aula', inicio: '14:10', fim: '14:55', tipo: 'aula' },
];

export interface OcorrenciaRecord {
  id: string;
  data: string;
  aula: string;
  turma: string;
  estudante: string;
  tutor?: string;
  professor: string;
  ocorrencia: string;
  medida: string;
  auxilio: string;
  descricao?: string;
  mediacao?: string;
  mediador?: string;
  status: string;
  criadoEm?: string;
  horarioRegistro?: string;
  dataPreenchimento?: string;
  timestampPreenchimento?: number;
}

export interface TratativaFamilia {
  id?: string;
  anoLetivo?: number;
  data: string;
  horario?: string;
  estudante: string;
  participantes?: string;
  relatoFatos?: string;
  combinados?: string;
  tratativa: string;
  mediador: string;
}

export interface OcorrenciasDatabase {
  estudantes: Array<{ nome: string; turma: string; tutor: string }>;
  professores: Array<{ nome: string; pin: string | number; perfil: string }>;
  turmasPersonalizadas?: string[];
  ocorrencias: string[];
  medidas: string[];
  aulas: string[];
  gradeHorarios?: HorarioAula[];
  auxilio: string[];
  registros: OcorrenciaRecord[];
  tratativasFamilia: TratativaFamilia[];
  geminiApiKey?: string;
}
