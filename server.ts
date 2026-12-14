import express from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { SchoolDatabase } from './server/database.js';
import {
  buildSliceTextPayload,
  extractPdfSlidesForMaterialDigital,
  extractSeducSliceNatively,
  indexPrioritizedCurriculumPdf,
  IndexedCurriculumPdf,
} from './server/curriculumPdfIndexer.js';
import { parseMaterialDigitalFromSlides } from './src/utils/materialDigitalParser.js';

async function startServer() {
  const app = express();
  const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const PORT = Number.isFinite(cliPort) && cliPort > 0
    ? cliPort
    : Number(process.env.PORT) || 3000;
  const hostArgIdx = process.argv.indexOf('--host');
  const HOST = hostArgIdx !== -1 && process.argv[hostArgIdx + 1]
    ? process.argv[hostArgIdx + 1]
    : '0.0.0.0';

  // Permite que o sistema seja incorporado (embedded) no Google Sites e em iframes
  app.use((req, res, next) => {
    res.removeHeader('X-Frame-Options');
    res.setHeader(
      'Content-Security-Policy',
      "frame-ancestors 'self' https://sites.google.com https://*.google.com *"
    );
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Accept');
    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }
    next();
  });

  app.use(express.json({ limit: '50mb' }));

  const db = SchoolDatabase.getInstance();

  // Lazy Gemini initialization helper
  let aiClient: GoogleGenAI | null = null;
  function getGeminiClient(): GoogleGenAI | null {
    if (aiClient) return aiClient;
    try {
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY || '';
      const httpOptions = {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      };
      if (apiKey) {
        aiClient = new GoogleGenAI({ apiKey, httpOptions });
      } else {
        aiClient = new GoogleGenAI({ httpOptions });
      }
      return aiClient;
    } catch (err) {
      console.warn('Gemini client initialization warning:', err);
      return null;
    }
  }

  async function callGeminiGenerateContent(ai: GoogleGenAI, contents: string, config?: any) {
    const candidateModels = [
      'gemini-4-hydrogen',
      'gemini-3.1-flash-lite'
    ];
    let lastError: any = null;
    for (const model of candidateModels) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents,
          ...(config ? { config } : {})
        });
        return response;
      } catch (err: any) {
        lastError = err;
        console.warn(`Tentativa de geração com modelo '${model}' falhou:`, err?.message || err);
      }
    }
    throw lastError;
  }

  // --- SISTEMA DE GESTÃO E PROTEÇÃO DE COTA GRATUITA DA IA ---
  interface DailyQuotaTracker {
    date: string; // YYYY-MM-DD (Horário de Brasília)
    requestsToday: number;
    maxFreeRequestsPerDay: number;
    isBlockedUntilNextDay: boolean;
    blockedReason: string | null;
    blockedAt: string | null;
  }

  function getSaoPauloDate(): string {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }

  const quotaTracker: DailyQuotaTracker = {
    date: getSaoPauloDate(),
    requestsToday: 0,
    maxFreeRequestsPerDay: 50, // Limite diário de segurança na cota gratuita para evitar qualquer cobrança
    isBlockedUntilNextDay: false,
    blockedReason: null,
    blockedAt: null,
  };

  function syncDailyQuota() {
    const today = getSaoPauloDate();
    if (quotaTracker.date !== today) {
      quotaTracker.date = today;
      quotaTracker.requestsToday = 0;
      quotaTracker.isBlockedUntilNextDay = false;
      quotaTracker.blockedReason = null;
      quotaTracker.blockedAt = null;
    }
  }

  function blockQuotaUntilTomorrow(reason: string) {
    quotaTracker.isBlockedUntilNextDay = true;
    quotaTracker.blockedReason = reason;
    quotaTracker.blockedAt = new Date().toISOString();
  }

  // --- API ROUTES ---

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // School overview
  app.get('/api/school-info', (req, res) => {
    try {
      const info = db.getSchoolInfo();
      res.json(info);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Classes list
  app.get('/api/classes', (req, res) => {
    try {
      const classes = db.getClasses();
      res.json(classes);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Students list with optional filters
  app.get('/api/students', (req, res) => {
    try {
      const { classId, riskLevel, status, search, role } = req.query;
      const userRole = (req.headers['x-user-role'] as string) || (role as string);
      let students = db.getStudents({
        classId: classId as string,
        riskLevel: riskLevel as string,
        status: status as string,
        search: search as string,
      });

      // Se a consulta for feita por usuário com papel de professor, oculta os telefones dos responsáveis
      if (userRole === 'professor') {
        students = students.map(s => ({
          ...s,
          guardianPhone: '',
        }));
      }

      res.json(students);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Single student details
  app.get('/api/students/:id', (req, res) => {
    try {
      const result = db.getStudentById(req.params.id);
      if (!result) {
        return res.status(404).json({ error: 'Estudante não encontrado' });
      }

      const userRole = (req.headers['x-user-role'] as string) || (req.query.role as string);
      if (userRole === 'professor' && result.student) {
        result.student = {
          ...result.student,
          guardianPhone: '',
        };
      }

      res.json(result);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Create new student
  app.post('/api/students', (req, res) => {
    try {
      const newStudent = db.createStudent(req.body);
      res.status(201).json(newStudent);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // Batch import students (via CSV or JSON list)
  app.post('/api/students/batch', (req, res) => {
    try {
      const { students } = req.body;
      if (!Array.isArray(students)) {
        return res.status(400).json({ error: 'Lista de estudantes inválida' });
      }
      const result = db.batchImportStudents(students);
      res.status(201).json(result);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // Update student
  app.put('/api/students/:id', (req, res) => {
    try {
      const updated = db.updateStudent(req.params.id, req.body);
      if (!updated) return res.status(404).json({ error: 'Estudante não encontrado' });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // Delete student
  app.delete('/api/students/:id', (req, res) => {
    try {
      const studentId = decodeURIComponent(req.params.id);
      const success = db.deleteStudent(studentId);
      if (!success) return res.status(404).json({ error: 'Estudante não encontrado' });
      res.json({ success: true, message: 'Estudante removido com sucesso' });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Create new class
  app.post('/api/classes', (req, res) => {
    try {
      const newClass = db.createClass(req.body);
      res.status(201).json(newClass);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // Update class
  app.put('/api/classes/:id', (req, res) => {
    try {
      const updated = db.updateClass(req.params.id, req.body);
      if (!updated) return res.status(404).json({ error: 'Turma não encontrada' });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // Delete class
  app.delete('/api/classes/:id', (req, res) => {
    try {
      const classId = decodeURIComponent(req.params.id);
      db.deleteClass(classId);
      res.json({ success: true, message: 'Turma removida com sucesso' });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Attendance history & alias for attendance-records
  const handleGetAttendance = (req: express.Request, res: express.Response) => {
    try {
      const { classId, date, studentId } = req.query;
      const records = db.getAttendanceRecords({
        classId: classId as string,
        date: date as string,
        studentId: studentId as string,
      });
      res.json(records);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  };
  app.get('/api/attendance', handleGetAttendance);
  app.get('/api/attendance-records', handleGetAttendance);

  // Batch attendance recording (chamada em tempo real / diário)
  // Automatically calculates absence streaks, fires alerts to guardians, and initiates Busca Ativa cases
  app.post('/api/attendance', (req, res) => {
    try {
      const { items, classId, recordedBy, date } = req.body;
      if (!items || !Array.isArray(items)) {
        return res.status(400).json({ error: 'Lista de presença inválida' });
      }
      const result = db.recordBatchAttendance(items, classId, recordedBy, date);
      res.json({
        success: true,
        recordedCount: result.recordedCount,
        newAlertsGenerated: result.newAlerts.length,
        newAlerts: result.newAlerts,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Excluir registros de frequência por data (e opcionalmente por turma)
  const handleDeleteAttendance = (req: any, res: any) => {
    try {
      const date = (req.query.date || req.body?.date) as string;
      const classId = (req.query.classId || req.body?.classId) as string;
      if (!date) {
        return res.status(400).json({ error: 'Parâmetro de data é obrigatório' });
      }
      const result = db.deleteAttendanceByDate(date, classId);
      res.json({
        success: true,
        deletedCount: result.deletedCount,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  };
  app.delete('/api/attendance', handleDeleteAttendance);
  app.delete('/api/attendance-records', handleDeleteAttendance);

  // Gate pass records (Controle de Entradas e Saídas fora do horário oficial)
  app.get('/api/gate-records', (req, res) => {
    try {
      const { date, classId } = req.query;
      const records = db.getGateRecords({
        date: date as string,
        classId: classId as string,
      });
      res.json(records);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/gate-records', (req, res) => {
    try {
      const {
        studentId,
        studentName,
        classId,
        className,
        date,
        time,
        type,
        classPeriodId,
        classPeriodName,
        classPeriodType,
        reason,
        guardianOrAuthorizedPerson,
        guardianPhone,
        recordedBy,
        notes,
        isRetroactive,
        registeredAt
      } = req.body;
      if (!studentId || !time || !type || !reason) {
        return res.status(400).json({ error: 'Campos obrigatórios ausentes para registro de movimentação de portaria' });
      }
      const newRecord = db.createGateRecord({
        studentId,
        studentName,
        classId,
        className,
        date: date || new Date().toISOString().split('T')[0],
        time,
        type,
        classPeriodId,
        classPeriodName,
        classPeriodType,
        reason,
        guardianOrAuthorizedPerson: guardianOrAuthorizedPerson || 'Não informado',
        guardianPhone,
        recordedBy: recordedBy || 'AOE - Portaria',
        notes,
        isRetroactive: Boolean(isRetroactive),
        registeredAt: registeredAt || new Date().toISOString(),
      });
      res.status(201).json(newRecord);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete('/api/gate-records/:id', (req, res) => {
    try {
      const success = db.deleteGateRecord(req.params.id);
      if (!success) return res.status(404).json({ error: 'Registro não encontrado' });
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Relatório de Turma/Ausência Diário para a Gestão mandar aos professores (Contingência SEDUC)
  app.get('/api/seduc-contingency-report', (req, res) => {
    try {
      const { date, classId } = req.query;
      const report = db.getSeducContingencyReport(date as string, classId as string);
      res.json(report);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Gestão de Usuários & Banco de Acessos (Perfil Master Administrador)
  app.get('/api/users', (req, res) => {
    try {
      res.json(db.getUsers());
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/users', (req, res) => {
    try {
      const { name, username, email, role, notes } = req.body;
      const newUser = db.createUser({ name, username, email, role, notes });
      res.status(201).json(newUser);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  const handleUserUpdate = (req: any, res: any) => {
    try {
      const { id } = req.params;
      const { name, email, role, notes, active } = req.body;
      const updatedUser = db.updateUser(id, { name, email, role, notes, active });
      res.json(updatedUser);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  };

  app.put('/api/users/:id', handleUserUpdate);
  app.patch('/api/users/:id', handleUserUpdate);

  app.delete('/api/users/:id', (req, res) => {
    try {
      const { id } = req.params;
      db.deleteUser(id);
      res.json({ success: true, message: 'Usuário removido com sucesso' });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  // Login de Usuário / Perfis de Acesso (Compatibilidade)
  app.post('/api/auth/login', (req, res) => {
    try {
      const { role, username, password } = req.body;
      
      let userRole: 'admin' | 'gestao_paac' | 'aoe' | 'professor' = 'gestao_paac';
      let name = 'Coordenação & Direção (PAAC)';
      let roleLabel = 'Gestão / PAAC (Acesso Total)';

      if (role === 'admin' || username?.toLowerCase()?.includes('admin')) {
        userRole = 'admin';
        name = 'Administrador Geral (Master)';
        roleLabel = 'Administrador (Master)';
      } else if (role === 'aoe' || username?.toLowerCase()?.includes('aoe')) {
        userRole = 'aoe';
        name = 'Carlos Eduardo (AOE - Secretaria & Portaria)';
        roleLabel = 'AOE - Agente de Organização Escolar';
      } else if (role === 'professor' || username?.toLowerCase()?.includes('prof')) {
        userRole = 'professor';
        name = 'Prof. Rogério S. (Docente da Turma)';
        roleLabel = 'Professor (Acesso Restrito)';
      } else {
        userRole = 'gestao_paac';
        name = 'Profª. Silvana Rocha (Coordenação & PAAC)';
        roleLabel = 'Gestão / PAAC (Acesso Total)';
      }

      res.json({
        success: true,
        user: {
          username: username || userRole,
          name,
          role: userRole,
          roleLabel,
        }
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Alerts list
  app.get('/api/alerts', (req, res) => {
    try {
      const alerts = db.getAlerts();
      res.json(alerts);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Send or re-send alert manually
  app.post('/api/alerts/send', (req, res) => {
    try {
      const { studentId, channel, messageContent, triggerReason, triggerLabel } = req.body;
      if (!studentId || !channel || !messageContent) {
        return res.status(400).json({ error: 'Dados incompletos para emissão de alerta' });
      }
      const alert = db.sendManualAlert({
        studentId,
        channel,
        messageContent,
        triggerReason,
        triggerLabel,
      });
      res.json(alert);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Update alert status (simulate delivery, read, or guardian response)
  const handleAlertStatus = (req: express.Request, res: express.Response) => {
    try {
      const { status, feedback, notes } = req.body;
      const updated = db.updateAlertStatus(req.params.id, status, feedback || notes);
      if (!updated) {
        return res.status(404).json({ error: 'Alerta não encontrado' });
      }
      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  };
  app.patch('/api/alerts/:id/status', handleAlertStatus);
  app.put('/api/alerts/:id/status', handleAlertStatus);

  // Interventions / Casos de Busca Ativa
  app.get('/api/interventions', (req, res) => {
    try {
      const cases = db.getInterventions();
      res.json(cases);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get('/api/interventions/:id', (req, res) => {
    try {
      const item = db.getInterventionById(req.params.id);
      if (!item) return res.status(404).json({ error: 'Caso não encontrado' });
      res.json(item);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/interventions', (req, res) => {
    try {
      const saved = db.saveIntervention(req.body);
      res.json(saved);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/interventions/:id/action', (req, res) => {
    try {
      const updated = db.addInterventionAction(req.params.id, req.body);
      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/interventions/delete-open', (req, res) => {
    try {
      db.deleteOpenInterventions();
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Monthly pedagogical reports
  app.get('/api/reports/monthly', (req, res) => {
    try {
      const month = req.query.month ? Number(req.query.month) : 9;
      const year = req.query.year ? Number(req.query.year) : 2026;
      const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
      const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
      const report = db.getMonthlyReport(month, year, startDate, endDate);
      res.json(report);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Status da cota gratuita diária da IA
  app.get('/api/ai/quota-status', (req, res) => {
    syncDailyQuota();
    res.json({
      date: quotaTracker.date,
      configured: Boolean(process.env.GEMINI_API_KEY || process.env.API_KEY),
      requestsToday: quotaTracker.requestsToday,
      maxFreeRequestsPerDay: quotaTracker.maxFreeRequestsPerDay,
      isBlockedUntilNextDay: quotaTracker.isBlockedUntilNextDay,
      blockedReason: quotaTracker.blockedReason,
      blockedAt: quotaTracker.blockedAt,
      resetsAt: '00:00 (Horário de Brasília)'
    });
  });

  // Handler compartilhado do Assistente Pedagógico com Controle de Cota e Fundamentação Legal
  const handlePedagogicalPlan = async (req: express.Request, res: express.Response) => {
    syncDailyQuota();

    const {
      studentName = 'Estudante',
      className = '',
      studentClass = '',
      schoolName = 'Unidade Escolar',
      consecutiveAbsences = 0,
      attendanceRate = 100,
      vulnerabilityFactors = [],
      guardianRelationship = 'Responsável Legal'
    } = req.body;

    const unitName = String(schoolName || 'Unidade Escolar').trim() || 'Unidade Escolar';
    const actualClass = className || studentClass;
    const isOver20Percent = attendanceRate <= 80 || consecutiveAbsences >= 4;
    const isOver10Percent = attendanceRate <= 90 || consecutiveAbsences >= 2;

    // Gerador de resposta baseada nas Fundamentações Legais Oficiais (SEDUC 39/2023, ECA Art. 56 e Lei 13.068/2008)
    const generateLegalFallback = (quotaExceeded = false, blockMessage?: string) => {
      let diagnostico = '';
      let recomendacoes: string[] = [];
      let mensagemSugerida = '';

      if (isOver20Percent) {
        // Marco de 20% de faltas / Faltas consecutivas reiteradas (Risco crítico de abandono)
        diagnostico = `O(A) estudante ${studentName} (${actualClass}) atingiu o marco crítico de infrequência (${consecutiveAbsences} faltas consecutivas / taxa de ${attendanceRate}%), enquadrando-se no marco de 20% de faltas previsto na Resolução SEDUC nº 39/2023 e no Art. 56 do ECA. Esgotadas as tratativas iniciais da unidade escolar, há necessidade iminente de formalização junto à rede protetiva.`;
        recomendacoes = [
          'Emissão de notificação formal obrigatória aos responsáveis legais, fundamentada na Lei Estadual nº 13.068/2008 e Resolução SEDUC nº 39/2023.',
          'Articulação imediata com o Programa CONVIVA SP para identificação e remoção de barreiras de vulnerabilidade e convivência escolar.',
          'Elaboração de relatório circunstanciado e formalização de encaminhamento ao Conselho Tutelar (nos termos do Artigo 56, II, da Lei Federal nº 8.069/1990 - ECA) diante da reiteração de faltas injustificadas.',
          'Pactuação de Plano Pedagógico de Reposição e Acolhimento junto aos professores da turma para retorno sem evasão.'
        ];
        mensagemSugerida = `Comunicado Oficial - ${unitName}: Prezada família de ${studentName}, informamos que o(a) estudante atingiu ${consecutiveAbsences} faltas consecutivas. Conforme determina a Resolução SEDUC nº 39/2023 e o Estatuto da Criança e do Adolescente (Art. 56), a frequência regular é obrigatória. Solicitamos o comparecimento urgente da família à escola hoje para alinhamento e apoio pedagógico, prevenindo o encaminhamento formal aos órgãos de proteção. Estamos de portas abertas!`;
      } else if (isOver10Percent) {
        // Marco de 10% de faltas (Acompanhamento e Prevenção)
        diagnostico = `O(A) estudante ${studentName} (${actualClass}) atingiu o marco de 10% de faltas da Resolução SEDUC nº 39/2023 (${consecutiveAbsences} faltas / taxa de ${attendanceRate}%). Trata-se de fase de intervenção preventiva para orientar a família e restabelecer a rotina regular de estudos antes que haja prejuízo curricular severo.`;
        recomendacoes = [
          'Contato direto de acolhimento e escuta ativa com a família para orientar sobre a importância da assiduidade (Resolução SEDUC nº 39/2023).',
          'Identificar se as faltas decorrem de problemas de transporte, saúde na família ou trabalho infantil para acionamento intersetorial precoce.',
          'Monitoramento prioritário da chamada diária nas próximas duas semanas pela equipe de mediação e gestão escolar.'
        ];
        mensagemSugerida = `Acompanhamento de Frequência - ${unitName}: Olá, responsáveis por ${studentName}! Identificamos ausências recentes e, em conformidade com o acompanhamento preventivo da Resolução SEDUC nº 39/2023, queremos entender como a escola pode ajudar a garantir que ${studentName} não perca as atividades e mantenha sua assiduidade regular. Por favor, entre em contato conosco. Contem sempre com nosso apoio!`;
      } else {
        // Acompanhamento inicial
        diagnostico = `O(A) estudante ${studentName} apresenta início de faltas pontuais que demandam registro preventivo conforme diretrizes da Busca Ativa escolar.`;
        recomendacoes = [
          'Registro da justificativa no diário escolar.',
          'Orientação aos responsáveis sobre o impacto de ausências intermitentes no aprendizado.'
        ];
        mensagemSugerida = `Olá, família de ${studentName}! Aqui é da ${unitName}. Notamos a ausência nas aulas recentes e queremos checar se está tudo bem com o(a) estudante. Estamos à disposição para qualquer suporte necessário!`;
      }

      return {
        diagnostico,
        recomendacoes,
        mensagemSugerida,
        fundamentacaoLegal: [
          'Resolução SEDUC nº 39, de 05/09/2023 (Procedimentos de Busca Ativa da Rede Paulista - marcos de 10% e 20% de faltas)',
          'Estatuto da Criança e do Adolescente (ECA - Lei Federal nº 8.069/1990, Artigo 56, II - Conselho Tutelar)',
          'Lei Estadual nº 13.068/2008 e Articulação Intersetorial com o Programa CONVIVA SP'
        ],
        quotaStatus: {
          quotaExceeded,
          isBlocked: quotaTracker.isBlockedUntilNextDay,
          reason: blockMessage || quotaTracker.blockedReason || (quotaExceeded ? 'Cota gratuita diária excedida. Função bloqueada até amanhã às 00:00 para evitar cobranças.' : null),
          requestsToday: quotaTracker.requestsToday,
          maxFreeRequestsPerDay: quotaTracker.maxFreeRequestsPerDay,
          resetsAt: '00:00 (Horário de Brasília)',
          source: 'motor_pedagogico_seduc_39'
        }
      };
    };

    // 1. Verifica se a cota já está bloqueada até o dia seguinte
    if (quotaTracker.isBlockedUntilNextDay) {
      return res.json(generateLegalFallback(true, quotaTracker.blockedReason || undefined));
    }

    // 2. Verifica se atingiu o limite de segurança diário da cota gratuita
    if (quotaTracker.requestsToday >= quotaTracker.maxFreeRequestsPerDay) {
      blockQuotaUntilTomorrow(
        `Limite diário de segurança da cota gratuita (${quotaTracker.maxFreeRequestsPerDay} requisições) foi atingido hoje. A IA externa foi bloqueada até as 00:00 de amanhã para garantir que você não tenha custos na sua chave de API.`
      );
      return res.json(generateLegalFallback(true, quotaTracker.blockedReason || undefined));
    }

    // 3. Tenta processar com o Gemini se houver cliente configurado
    const ai = getGeminiClient();
    if (ai) {
      try {
        const prompt = `Você é um especialista pedagógico da Busca Ativa Escolar da Rede Estadual de Ensino de São Paulo (SEDUC-SP).
Elabore um plano de intervenção técnico e humanizado para o seguinte estudante em risco de infrequência ou evasão:
- Estudante: ${studentName} (${actualClass})
- Faltas consecutivas: ${consecutiveAbsences}
- Frequência atual acumulada: ${attendanceRate}%
- Fatores de vulnerabilidade: ${vulnerabilityFactors?.join(', ') || 'Ausências reiteradas sem justificativa formal'}
- Responsável: ${guardianRelationship}

FUNDAMENTAÇÃO LEGAL OBRIGATÓRIA A SEGUIR:
1. Resolução SEDUC nº 39, de 5 de setembro de 2023:
   - 10% de faltas: comunicação imediata aos pais/responsáveis orientando sobre a importância da frequência;
   - 20% de faltas: comunicação formal aos responsáveis com base na Lei Estadual nº 13.068/2008;
   - Persistindo a situação: esgotados os recursos escolares, acionamento obrigatório do Conselho Tutelar e do programa CONVIVA SP (Programa de Melhoria da Convivência e Proteção Escolar).
2. Estatuto da Criança e do Adolescente (ECA - Lei Federal nº 8.069/1990, Artigo 56, inciso II):
   - Os dirigentes escolares devem comunicar ao Conselho Tutelar os casos de reiteração de faltas injustificadas e evasão escolar, esgotados os recursos escolares.

Responda ESTRITAMENTE em formato JSON com as seguintes chaves:
{
  "diagnostico": "Resumo empático e técnico do caso citando o enquadramento na Resolução SEDUC nº 39/2023 e Art. 56 do ECA (2 a 3 frases)",
  "recomendacoes": ["Ação imediata escolar", "Ação formal com base na Lei 13.068/2008 ou CONVIVA SP", "Ação de rede protetiva / Conselho Tutelar se aplicável", "Acolhimento pedagógico"],
  "mensagemSugerida": "Mensagem empática para WhatsApp para o responsável (sem tom punitivo, informando com respeito a fundamentação na Resolução SEDUC 39/2023 e convidando com acolhimento para a escola)"
}`;

        const response = await callGeminiGenerateContent(ai, prompt, { responseMimeType: 'application/json' });

        const text = response.text || '';
        const parsed = JSON.parse(text);

        // Incrementa o contador de requisições do dia
        quotaTracker.requestsToday++;

        // Se atingiu o limite de segurança com esta chamada, bloqueia as próximas até amanhã
        if (quotaTracker.requestsToday >= quotaTracker.maxFreeRequestsPerDay) {
          blockQuotaUntilTomorrow(
            `Limite diário de segurança da cota gratuita (${quotaTracker.maxFreeRequestsPerDay} requisições) atingido. A IA externa foi bloqueada até as 00:00 de amanhã para garantir custo zero.`
          );
        }

        return res.json({
          ...parsed,
          fundamentacaoLegal: [
            'Resolução SEDUC nº 39/2023 (Marcos de 10% e 20% de faltas)',
            'Estatuto da Criança e do Adolescente (ECA - Lei nº 8.069/1990, Artigo 56)',
            'Lei Estadual nº 13.068/2008 & Articulação com CONVIVA SP'
          ],
          quotaStatus: {
            quotaExceeded: false,
            isBlocked: quotaTracker.isBlockedUntilNextDay,
            requestsToday: quotaTracker.requestsToday,
            maxFreeRequestsPerDay: quotaTracker.maxFreeRequestsPerDay,
            resetsAt: '00:00 (Horário de Brasília)',
            source: 'gemini_ai'
          }
        });
      } catch (err: any) {
        console.warn('Falha ou cota da API Gemini atingida:', err?.message || err);
        // Se o Google reportar erro de cota / 429 / ResourceExhausted, bloqueia até amanhã imediatamente
        const isQuotaErr =
          err?.status === 429 ||
          String(err?.message || '').toLowerCase().includes('quota') ||
          String(err?.message || '').toLowerCase().includes('resource_exhausted') ||
          String(err?.message || '').toLowerCase().includes('rate limit');

        if (isQuotaErr) {
          blockQuotaUntilTomorrow(
            'O Google identificou que a cota gratuita de requisições foi atingida (código 429/ResourceExhausted). Para garantir que você não tenha custos, a função foi bloqueada até as 00:00 de amanhã.'
          );
          return res.json(generateLegalFallback(true, quotaTracker.blockedReason || undefined));
        }
      }
    }

    // Fallback padrão com fundamentação legal quando IA não configurada
    return res.json(generateLegalFallback(false));
  };

  // Ambos endpoints mapeados para retrocompatibilidade
  app.post('/api/ai/pedagogical-plan', handlePedagogicalPlan);
  app.post('/api/ai/intervention-plan', handlePedagogicalPlan);

  // --- FORMATAÇÃO INTELIGENTE DE OCORRÊNCIA E MENSAGEM WHATSAPP COM GEMINI ---
  const handleFormatOccurrence = async (req: express.Request, res: express.Response) => {
    syncDailyQuota();

    const {
      descricao = '',
      estudante = 'Estudante',
      turma = '',
      ocorrencia = '',
      medida = '',
      professor = '',
      aula = '',
      schoolName = 'Unidade Escolar',
    } = req.body;

    const unitName = String(schoolName || 'Unidade Escolar').trim() || 'Unidade Escolar';
    const rawTrim = (descricao || '').trim();

    const generateFallback = () => {
      // Fallback estrito: reformula apenas o texto digitado, sem injetar opções
      let formattedDescription = rawTrim;
      if (formattedDescription) {
        // Correção básica de primeira letra e ponto final
        formattedDescription = formattedDescription.charAt(0).toUpperCase() + formattedDescription.slice(1);
        if (!/[.!?]$/.test(formattedDescription)) {
          formattedDescription += '.';
        }
      }

      const whatsappMsg = `*${unitName} - Acompanhamento Escolar*\n\n` +
        `Olá, família de *${estudante}* (${turma || 'Turma'}).\n\n` +
        `Gostaríamos de informar que hoje, durante a aula (${aula || 'horário letivo'}), foi registrado um apontamento referente a *${ocorrencia || 'convivência escolar'}*.\n\n` +
        (formattedDescription ? `📝 *Relato da aula:* "${formattedDescription}"\n` : '') +
        (medida ? `⚖️ *Medida pedagógica aplicada:* ${medida}\n\n` : '\n') +
        `Pedimos o apoio e o diálogo da família em casa para reforçarmos juntos o compromisso com os estudos e a convivência respeitosa na escola. Estamos sempre de portas abertas para qualquer dúvida ou apoio.\n\n` +
        `Atenciosamente,\n*Equipe Gestora — ${unitName}*`;

      return {
        descricaoFormatada: formattedDescription,
        mensagemWhatsApp: whatsappMsg,
        source: 'motor_pedagogico_fallback'
      };
    };

    if (quotaTracker.isBlockedUntilNextDay || quotaTracker.requestsToday >= quotaTracker.maxFreeRequestsPerDay) {
      return res.json(generateFallback());
    }

    const ai = getGeminiClient();
    if (ai) {
      try {
        const prompt = `Você é um assistente pedagógico especializado em mediação escolar, correção gramatical e comunicação clara e respeitosa com famílias e responsáveis na educação básica da rede pública.

Sua tarefa principal é ler o texto do relato digitado pelo professor e reformular EXCLUSIVAMENTE o texto escrito ali:
1. "descricaoFormatada": Reformule APENAS o relato escrito pelo professor.
   - Corrija erros gramaticais, de concordância, pontuação e ortografia em português (pt-BR).
   - Ajuste a linguagem para que seja formal, respeitosa, educada e empática.
   - Deixe o texto claro e simples, de fácil compreensão para que qualquer pai, mãe ou responsável compreenda com exatidão o que aconteceu em sala.
   - Mantenha 100% de fidelidade aos fatos narrados pelo professor, eliminando desabafos ou gírias sem alterar o conteúdo factual.
   - REGRA CRÍTICA: NÃO adicione metadados (como "Registro pedagógico em sala", nome do professor, nome da turma, medidas tomadas ou opções prévias) na "descricaoFormatada". Retorne apenas o parágrafo do relato reescrito.

2. "mensagemWhatsApp": Mensagem completa, empática e acolhedora pronta para ser enviada aos pais pelo WhatsApp da escola, explicando o ocorrido de forma gentil e solicitando diálogo da família.

TEXTO DO RELATO DIGITADO PELO PROFESSOR:
"${rawTrim || ocorrencia}"

CONTEXTO ADICIONAL PARA O WHATSAPP:
- Estudante: ${estudante}
- Turma: ${turma}
- Horário / Aula: ${aula}
- Professor: ${professor}
- Ocorrência: ${ocorrencia}
- Medida Aplicada: ${medida}

Responda ESTRITAMENTE em formato JSON com as chaves:
{
  "descricaoFormatada": "Texto reformulado exclusivamente a partir do relato do professor, com gramática correta e tom educado/respeitoso para compreensão dos responsáveis",
  "mensagemWhatsApp": "Mensagem formatada com emojis discretos (*negrito* para nomes e destaques) para enviar aos pais no WhatsApp"
}`;

        const response = await callGeminiGenerateContent(ai, prompt, { responseMimeType: 'application/json' });

        const text = response.text || '';
        const parsed = JSON.parse(text);

        quotaTracker.requestsToday++;
        return res.json({
          descricaoFormatada: parsed.descricaoFormatada ? parsed.descricaoFormatada.trim() : generateFallback().descricaoFormatada,
          mensagemWhatsApp: parsed.mensagemWhatsApp || generateFallback().mensagemWhatsApp,
          source: 'gemini_ai'
        });
      } catch (err: any) {
        console.warn('Erro na formatação com Gemini:', err?.message || err);
        return res.json(generateFallback());
      }
    }

    return res.json(generateFallback());
  };

  // --- FORMATAÇÃO INTELIGENTE DE DESCRIÇÃO COM GEMINI (PROMPT PEDAGÓGICO REQUISITADO) ---
  app.post('/api/ai/format-description', async (req: express.Request, res: express.Response) => {
    syncDailyQuota();
    const { texto = '', descricao = '' } = req.body;
    const rawTrim = (texto || descricao || '').trim();

    if (!rawTrim) {
      return res.status(400).json({ error: 'Texto não fornecido para formatação' });
    }

    const sanitizeText = (t: string) => {
      if (!t) return '';
      let limpo = t.trim();
      limpo = limpo.replace(/^#+\s+.*?\n+/i, '');
      limpo = limpo.replace(/^\*\*.*?\*\*\s*:?\s*/i, '');
      limpo = limpo.replace(/^(comunicado|notificação|aviso|informe|relato|registro|parecer|mensagem|termo)\s+(aos\s+responsáveis|aos\s+pais|à\s+família|escolar|pedagógico|disciplinar)\s*:?\s*/gi, '');
      limpo = limpo.replace(/^(prezados|senhores|caros)\s+(pais|responsáveis|familiares)\s*:?,?\s*/gi, '');
      limpo = limpo.replace(/^["'«»“”]/g, '').replace(/["'«»“”]$/g, '');
      return limpo.trim();
    };

    const fallbackText = () => {
      let f = rawTrim.charAt(0).toUpperCase() + rawTrim.slice(1);
      if (!/[.!?]$/.test(f)) f += '.';
      return sanitizeText(f);
    };

    const ai = getGeminiClient();
    if (ai) {
      try {
        const prompt = `Atue como um assistente pedagógico. Sua tarefa é reescrever, revisar e formatar esse texto, pois uma cópia será entregue aos responsáveis do estudante.
Siga estas diretrizes:
Correção Gramatical: Aplique a norma-padrão da língua portuguesa, corrigindo erros de digitação, pontuação e concordância.
Linguagem Simples e Acessível: Reescreva o texto de forma que qualquer responsável compreenda o contexto sem dificuldade. Evite jargões técnicos da área da educação.
Tom Profissional: Mantenha a objetividade, o respeito e a imparcialidade. O texto deve relatar o fato de forma descritiva, sem julgamentos de valor desnecessários.
Fidelidade aos Fatos: Apenas organize e estruture as informações fornecidas. Nunca adicione detalhes ou fatos que não estejam nas minhas anotações originais.
Estruturação: Entregue o resultado em um formato limpo e fácil de ler.

TEXTO ORIGINAL:
"${rawTrim}"

REGRA CRÍTICA E ABSOLUTA:
- NÃO coloque títulos, cabeçalhos nem saudações como "Comunicado aos Responsáveis", "Prezados Pais", "Relato Pedagógico", "Comunicado Escolar" ou similares.
- NÃO adicione introduções ("Aqui está o texto:"), sem aspas adicionais, sem preâmbulos e sem explicações.
- Retorne APENAS o parágrafo descritivo do fato ocorrido.`;

        const response = await callGeminiGenerateContent(ai, prompt);

        const formatted = response.text ? sanitizeText(response.text.trim()) : fallbackText();
        quotaTracker.requestsToday++;
        return res.json({
          descricaoFormatada: formatted || fallbackText(),
          source: 'gemini_ai'
        });
      } catch (err: any) {
        console.warn('Erro ao formatar descrição com Gemini API:', err?.message || err);
        return res.json({
          descricaoFormatada: fallbackText(),
          source: 'motor_pedagogico_fallback',
          error: err?.message
        });
      }
    }

    return res.json({
      descricaoFormatada: fallbackText(),
      source: 'motor_pedagogico_fallback'
    });
  });

  app.post('/api/ai/format-occurrence', handleFormatOccurrence);
  app.post('/api/ai/format-occurrence-whatsapp', handleFormatOccurrence);

  // --- GOOGLE SHEETS / DRIVE DATABASE INTEGRATION ---

  // Get current Google Sheets integration status and metadata
  app.get('/api/google-sheets/config', (req, res) => {
    try {
      const config = db.getGoogleSheetsConfig();
      res.json(config);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Save/link existing Google Spreadsheet ID
  app.post('/api/google-sheets/config', (req, res) => {
    try {
      const { spreadsheetId, title, userEmail } = req.body;
      if (!spreadsheetId) {
        return res.status(400).json({ error: 'ID da planilha é obrigatório' });
      }

      const cleanId = spreadsheetId.includes('/d/')
        ? spreadsheetId.split('/d/')[1].split('/')[0]
        : spreadsheetId.trim();

      const updated = db.updateGoogleSheetsConfig({
        spreadsheetId: cleanId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${cleanId}/edit`,
        title: title || 'EduScope 360 - Banco de Dados Escolar',
        connectedUserEmail: userEmail || null,
        lastSync: new Date().toISOString(),
      });

      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Create official Google Sheets database directly in user's Drive
  app.post('/api/google-sheets/create', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token de autenticação Google ausente ou inválido' });
    }

    try {
      const { userEmail, schoolName } = req.body;
      const unitLabel = String(schoolName || 'EduScope 360').trim() || 'EduScope 360';
      const title = `${unitLabel} - Banco de Dados Oficial (Busca Ativa & Diário)`;

      // 1. Create Spreadsheet with predefined sheets
      const createResp = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          properties: {
            title,
            locale: 'pt_BR',
            timeZone: 'America/Sao_Paulo',
          },
          sheets: [
            { properties: { title: 'Alunos', gridProperties: { frozenRowCount: 1 } } },
            { properties: { title: 'Calendario_Frequencia', gridProperties: { frozenRowCount: 1 } } },
            { properties: { title: 'Frequencia_Diaria', gridProperties: { frozenRowCount: 1 } } },
            { properties: { title: 'Buscas_Ativas', gridProperties: { frozenRowCount: 1 } } },
            { properties: { title: 'Portaria_Movimentacoes', gridProperties: { frozenRowCount: 1 } } },
            { properties: { title: 'Alertas_Responsaveis', gridProperties: { frozenRowCount: 1 } } },
            { properties: { title: 'Turmas', gridProperties: { frozenRowCount: 1 } } },
            { properties: { title: 'Usuarios_Login', gridProperties: { frozenRowCount: 1 } } },
          ],
        }),
      });

      if (!createResp.ok) {
        const errText = await createResp.text();
        console.error('Google Sheets API Error (Create):', errText);
        return res.status(createResp.status).json({
          error: `Erro da API Google Sheets ao criar planilha: ${errText}`,
        });
      }

      const sheetData = await createResp.json();
      const spreadsheetId = sheetData.spreadsheetId;
      const spreadsheetUrl =
        sheetData.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

      // 2. Populate all sheets with current database records
      const datasets = db.getSpreadsheetDatasets();
      const batchData = Object.entries(datasets).map(([sheetName, rows]) => ({
        range: `${sheetName}!A1`,
        values: rows,
      }));

      const populateResp = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            valueInputOption: 'USER_ENTERED',
            data: batchData,
          }),
        }
      );

      if (!populateResp.ok) {
        console.warn('Populate Warning:', await populateResp.text());
      }

      const raw = db.getAllDataRaw();
      const config = db.updateGoogleSheetsConfig({
        spreadsheetId,
        spreadsheetUrl,
        title,
        lastSync: new Date().toISOString(),
        connectedUserEmail: userEmail || null,
        syncedCounts: {
          students: raw.students.length,
          attendance: raw.attendanceRecords.length,
          interventions: raw.interventions.length,
          gateRecords: (raw.gateRecords || []).length,
          alerts: raw.alerts.length,
        },
      });

      res.json({
        success: true,
        message: 'Planilha oficial do Google criada e alimentada com sucesso!',
        config,
      });
    } catch (e: any) {
      console.error('Server error creating Google Sheet:', e);
      res.status(500).json({ error: e.message });
    }
  });

  // Sync system data to Google Sheet
  app.post('/api/google-sheets/sync-to-sheet', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token de autenticação Google ausente ou inválido' });
    }

    try {
      const { spreadsheetId: paramId, userEmail } = req.body;
      const config = db.getGoogleSheetsConfig();
      const spreadsheetId = paramId || config.spreadsheetId;

      if (!spreadsheetId) {
        return res.status(400).json({ error: 'Nenhuma planilha vinculada para sincronização' });
      }

      const datasets = db.getSpreadsheetDatasets();
      const batchData = Object.entries(datasets).map(([sheetName, rows]) => ({
        range: `${sheetName}!A1`,
        values: rows,
      }));

      const syncResp = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            valueInputOption: 'USER_ENTERED',
            data: batchData,
          }),
        }
      );

      if (!syncResp.ok) {
        const errText = await syncResp.text();
        return res.status(syncResp.status).json({
          error: `Erro ao sincronizar com Google Sheets: ${errText}`,
        });
      }

      const raw = db.getAllDataRaw();
      const updatedConfig = db.updateGoogleSheetsConfig({
        spreadsheetId,
        lastSync: new Date().toISOString(),
        connectedUserEmail: userEmail || config.connectedUserEmail,
        syncedCounts: {
          students: raw.students.length,
          attendance: raw.attendanceRecords.length,
          interventions: raw.interventions.length,
          gateRecords: (raw.gateRecords || []).length,
          alerts: raw.alerts.length,
        },
      });

      res.json({
        success: true,
        message: 'Dados sincronizados com sucesso na sua Planilha Google!',
        config: updatedConfig,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Import students updated in Google Sheet back into the system
  app.post('/api/google-sheets/sync-from-sheet', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token de autenticação Google ausente ou inválido' });
    }

    try {
      const config = db.getGoogleSheetsConfig();
      const spreadsheetId = req.body.spreadsheetId || config.spreadsheetId;

      if (!spreadsheetId) {
        return res.status(400).json({ error: 'Nenhuma planilha vinculada' });
      }

      const getResp = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/Alunos!A1:S500`,
        {
          headers: { Authorization: authHeader },
        }
      );

      if (!getResp.ok) {
        const errText = await getResp.text();
        return res.status(getResp.status).json({ error: `Erro ao ler planilha: ${errText}` });
      }

      const result = await getResp.json();
      const rows = result.values || [];
      const importResult = db.importStudentsFromGoogleSheet(rows);

      res.json({
        success: true,
        message: `${importResult.updatedCount} estudante(s) atualizados a partir da Planilha Google.`,
        updatedCount: importResult.updatedCount,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // =========================================================================
  // SERVIÇO DE DISPARO DE WHATSAPP EM SEGUNDO PLANO (GATEWAY & ANTI-SPAM)
  // Permite envio 100% automático no servidor sem abrir WhatsApp Web
  // =========================================================================
  // =========================================================================
  // SERVIÇO DE DISPARO DE WHATSAPP EM SEGUNDO PLANO (GATEWAY & ANTI-SPAM)
  // Permite envio 100% automático no servidor sem abrir WhatsApp Web
  // =========================================================================
  let whatsappGatewayConfig = {
    provider: 'meta_cloud', // 'meta_cloud' | 'evolution' | 'zapi' | 'webhook'
    endpointUrl: '',
    apiToken: '',
    instanceName: '',
    phoneId: '',
    delaySeconds: 15, // Cadência segura anti-spam padrão entre cada destinatário
    isConfigured: false,
  };

  app.get('/api/whatsapp/config', (req, res) => {
    res.json({
      ...whatsappGatewayConfig,
      isConfigured: Boolean(
        (whatsappGatewayConfig.endpointUrl && whatsappGatewayConfig.apiToken) ||
        (whatsappGatewayConfig.provider === 'meta_cloud' && whatsappGatewayConfig.apiToken && whatsappGatewayConfig.phoneId)
      ),
      apiToken: whatsappGatewayConfig.apiToken ? '••••••••' + whatsappGatewayConfig.apiToken.slice(-4) : '',
    });
  });

  app.post('/api/whatsapp/config', (req, res) => {
    try {
      const { provider, endpointUrl, apiToken, instanceName, phoneId, delaySeconds } = req.body;
      whatsappGatewayConfig = {
        provider: provider || whatsappGatewayConfig.provider,
        endpointUrl: endpointUrl !== undefined ? endpointUrl.trim() : whatsappGatewayConfig.endpointUrl,
        apiToken: apiToken !== undefined ? apiToken.trim() : whatsappGatewayConfig.apiToken,
        instanceName: instanceName !== undefined ? instanceName.trim() : whatsappGatewayConfig.instanceName,
        phoneId: phoneId !== undefined ? phoneId.trim() : whatsappGatewayConfig.phoneId,
        delaySeconds: delaySeconds ? Number(delaySeconds) : whatsappGatewayConfig.delaySeconds,
        isConfigured: Boolean(
          (endpointUrl && apiToken) ||
          (provider === 'meta_cloud' && apiToken && phoneId)
        ),
      };
      res.json({ success: true, config: whatsappGatewayConfig });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/whatsapp/test', async (req, res) => {
    try {
      const { phone = '11999999999', testMessage = 'Teste de conexão Busca Ativa' } = req.body;
      const isConfigured = Boolean(
        (whatsappGatewayConfig.endpointUrl && whatsappGatewayConfig.apiToken) ||
        (whatsappGatewayConfig.provider === 'meta_cloud' && whatsappGatewayConfig.apiToken && whatsappGatewayConfig.phoneId)
      );

      if (!isConfigured) {
        return res.status(400).json({
          success: false,
          error: 'Gateway não configurado. Forneça URL da API e Token/Chave de Acesso para habilitar envio autônomo.',
        });
      }

      // Test real connection
      const cleanPhone = String(phone).replace(/\D/g, '');
      const fullPhone = cleanPhone.startsWith('55') ? cleanPhone : `55${cleanPhone}`;

      let fetchUrl = whatsappGatewayConfig.endpointUrl;
      let headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'apikey': whatsappGatewayConfig.apiToken,
        'Authorization': `Bearer ${whatsappGatewayConfig.apiToken}`,
      };
      let bodyPayload: any = {};

      if (whatsappGatewayConfig.provider === 'meta_cloud') {
        fetchUrl = `https://graph.facebook.com/v19.0/${whatsappGatewayConfig.phoneId || 'me'}/messages`;
        bodyPayload = {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: fullPhone,
          type: 'text',
          text: { preview_url: false, body: testMessage },
        };
      } else if (whatsappGatewayConfig.provider === 'zapi') {
        bodyPayload = {
          phone: fullPhone,
          message: testMessage,
        };
      } else {
        // Evolution API / Gateway Webhook
        bodyPayload = {
          number: fullPhone,
          text: testMessage,
          options: { delay: 1200, presence: 'composing' },
        };
      }

      const testResp = await fetch(fetchUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
      });

      const respData = await testResp.json().catch(() => ({}));
      if (testResp.ok) {
        return res.json({ success: true, message: 'Teste enviado com sucesso!', response: respData });
      } else {
        return res.status(testResp.status).json({
          success: false,
          error: `Erro retornado pelo Gateway (${testResp.status}): ${JSON.stringify(respData)}`,
        });
      }
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Falha ao testar conexão' });
    }
  });

  app.post('/api/whatsapp/send', async (req, res) => {
    try {
      const { phone, message, studentName, guardianName } = req.body;
      if (!phone || !message) {
        return res.status(400).json({ error: 'Telefone e mensagem são obrigatórios' });
      }

      const cleanPhone = String(phone).replace(/\D/g, '');
      const fullPhone = cleanPhone.startsWith('55') ? cleanPhone : `55${cleanPhone}`;

      const isConfigured = Boolean(
        (whatsappGatewayConfig.endpointUrl && whatsappGatewayConfig.apiToken) ||
        (whatsappGatewayConfig.provider === 'meta_cloud' && whatsappGatewayConfig.apiToken && whatsappGatewayConfig.phoneId)
      );

      // Se houver Gateway ou Meta Cloud API configurada
      if (isConfigured) {
        let fetchUrl = whatsappGatewayConfig.endpointUrl;
        let headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'apikey': whatsappGatewayConfig.apiToken,
          'Authorization': `Bearer ${whatsappGatewayConfig.apiToken}`,
        };
        let bodyPayload: any = {};

        if (whatsappGatewayConfig.provider === 'meta_cloud') {
          fetchUrl = `https://graph.facebook.com/v19.0/${whatsappGatewayConfig.phoneId || 'me'}/messages`;
          bodyPayload = {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: fullPhone,
            type: 'text',
            text: { preview_url: false, body: message },
          };
        } else if (whatsappGatewayConfig.provider === 'zapi') {
          bodyPayload = {
            phone: fullPhone,
            message: message,
          };
        } else {
          // Evolution API / Gateway Webhook
          bodyPayload = {
            number: fullPhone,
            text: message,
            options: { delay: 1200, presence: 'composing' },
          };
        }

        const gatewayResp = await fetch(fetchUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyPayload),
        });

        const respData = await gatewayResp.json().catch(() => ({}));

        if (!gatewayResp.ok) {
          return res.status(gatewayResp.status).json({
            success: false,
            error: `Erro no Gateway (${gatewayResp.status}): ${JSON.stringify(respData)}`,
            provider: whatsappGatewayConfig.provider,
            phone: fullPhone,
          });
        }

        return res.json({
          success: true,
          provider: whatsappGatewayConfig.provider,
          dispatchedAt: new Date().toISOString(),
          phone: fullPhone,
          response: respData,
        });
      }

      // Se NÃO houver gateway de API configurado, recusa o envio autônomo com instrução clara
      return res.status(422).json({
        success: false,
        notConfigured: true,
        error: 'Nenhum Gateway de API de WhatsApp conectado no servidor. Para envio 100% automático em segundo plano, conecte um Gateway (Evolution API, Z-API ou Meta Cloud API) ou use o modo Fila Assistida (WhatsApp Web).',
      });
    } catch (err: any) {
      console.error('Erro no envio de WhatsApp pelo servidor:', err);
      return res.status(500).json({ error: err.message || 'Falha ao processar mensagem no servidor' });
    }
  });

  // Nota: Os proxies legados do Google Apps Script (/api/sheets-ocorrencias e /api/sheets-tablets)
  // foram descontinuados na Fase 3; Ocorrências e Tablets operam 100% em subcoleções escaláveis no Firestore.

  // --- IMPORTAÇÃO DE HORÁRIO ESCOLAR VIA PDF (EXTRAÇÃO ESTRITA SEM ALUCINAÇÃO) ---
  app.post('/api/timetable/import-pdf', async (req, res) => {
    try {
      const { fileBase64, fileName, classes = [], periods = [], fixedTerms = [] } = req.body || {};

      if (!fileBase64 || typeof fileBase64 !== 'string') {
        return res.status(400).json({ error: 'Arquivo PDF não recebido ou inválido.' });
      }

      const cleanBase64 = fileBase64.replace(/^data:application\/pdf;base64,/i, '').trim();
      if (!cleanBase64) {
        return res.status(400).json({ error: 'Conteúdo Base64 do PDF está vazio.' });
      }

      const ai = getGeminiClient();
      if (!ai) {
        return res.status(500).json({
          error: 'Serviço de leitura de PDF indisponível no servidor. Verifique a chave de API configurada no ambiente.',
        });
      }

      const classListText = Array.isArray(classes) && classes.length > 0
        ? classes.map((c: any) => String(c.name || c)).join(', ')
        : 'Não informadas (extrair exatamente como escrito no PDF)';

      const periodListText = Array.isArray(periods) && periods.length > 0
        ? periods
            .filter((p: any) => !p.isBreak && Number(p.number) > 0)
            .map((p: any) => `${p.number}ª aula (${p.start || p.startTime || ''}-${p.end || p.endTime || ''})`)
            .join(', ')
        : '1ª a 9ª aula';

      const fixedTermsText = Array.isArray(fixedTerms) && fixedTerms.length > 0
        ? fixedTerms.join(', ')
        : 'TUTORIA, CLUBES, ELETIVAS, EDU PROFISSIONAL, ALMOÇO, INTERVALO';

      const extractionPrompt = `Analise o arquivo PDF do horário escolar em anexo ("${fileName || 'horario.pdf'}") e extraia TODAS as aulas e atividades fixas presentes na grade.

REGRAS ESTRITAS DE FIDELIDADE (ZERO ALUCINAÇÃO):
1. Extraia EXCLUSIVAMENTE o que está literalmente escrito no documento PDF.
2. JAMAIS invente, complete ou deduza aulas, professores ou turmas que não estejam visíveis no PDF.
3. Mapeamento dos dias da semana (dayOfWeek):
   - 1 = Segunda-feira
   - 2 = Terça-feira
   - 3 = Quarta-feira
   - 4 = Quinta-feira
   - 5 = Sexta-feira
4. Mapeamento do número da aula (periodNumber): número inteiro de 1 a 9 correspondente à ordem da aula no dia (${periodListText}). Ignore linhas de intervalo/recreio, exceto se houver atividade fixa marcada (ex.: ALMOÇO, TUTORIA) associada a um número de aula.
5. Turmas cadastradas na escola para referência de nomenclatura: ${classListText}.
   - Se a turma no PDF corresponder claramente a uma das turmas da lista (ex.: "6A" ou "6ºA" -> "6º Ano A"), use o nome exato da lista ou mantenha o texto exato do PDF caso seja outra turma.
6. Para cada célula preenchida (ATENÇÃO MÁXIMA À DIFERENÇA ENTRE PROFESSOR E DISCIPLINA):
   - Se for atividade fixa institucional (${fixedTermsText}) sem professor individual atribuído, preencha "fixedLabel" com o nome da atividade (em maiúsculas) e deixe "discipline" e "teacherName" vazios.
   - Disciplinas como PROJETO DE VIDA (PV), ARTE, ED. FÍSICA, TECNOLOGIA, EMA, ORIENTAÇÃO DE ESTUDOS são aulas regulares com professor: extraia SEMPRE o nome do professor em "teacherName" e a disciplina em "discipline" (NUNCA marque Projeto de Vida ou Arte como fixedLabel).
   - Padrão comum em horários PEI/SEDUC-SP: "NOME DO PROFESSOR (DISCIPLINA)" — ex.: "MARIA (PORT)", "CARLOS (MAT)", "ANA (PROJETO DE VIDA)", "JULIA (ARTE)". Nesse caso, o texto FORA dos parênteses é "teacherName" (a pessoa) e o texto DENTRO dos parênteses é "discipline" (a matéria).
   - Em outros layouts (duas linhas ou separados por traço/barra), coloque SEMPRE o nome da matéria/componente curricular em "discipline" e SEMPRE o nome da pessoa docente em "teacherName".
   - REGRA CRÍTICA: JAMAIS coloque o nome de uma disciplina/matéria no campo "teacherName". Se a célula realmente não trouxer nome de professor no PDF, preencha "discipline" e deixe "teacherName" como string vazia "".
7. Em "warnings", informe brevemente qualquer trecho ilegível, página sem tabela ou ambiguidade encontrada (ou lista vazia se tudo estiver claro).`;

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
            'Você é um extrator tabular de alta precisão para horários escolares brasileiros (SEDUC-SP / PEI). Retorne exclusivamente JSON fiel ao documento PDF enviado, sem inventar nenhum dado.',
          responseMimeType: 'application/json',
          seed: 42,
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              entries: {
                type: Type.ARRAY,
                description: 'Lista de todas as células de aula ou atividades fixas encontradas no PDF.',
                items: {
                  type: Type.OBJECT,
                  properties: {
                    dayOfWeek: {
                      type: Type.INTEGER,
                      description: 'Dia da semana: 1=Segunda, 2=Terça, 3=Quarta, 4=Quinta, 5=Sexta',
                    },
                    periodNumber: {
                      type: Type.INTEGER,
                      description: 'Número da aula no dia (1 a 9)',
                    },
                    rawClassName: {
                      type: Type.STRING,
                      description: 'Nome da turma conforme consta no PDF (ou correspondência exata da lista de turmas)',
                    },
                    discipline: {
                      type: Type.STRING,
                      description: 'Nome da disciplina (vazio se for atividade fixa)',
                    },
                    teacherName: {
                      type: Type.STRING,
                      description: 'Nome do professor (vazio se não constar ou se for atividade fixa)',
                    },
                    fixedLabel: {
                      type: Type.STRING,
                      description: 'Nome da atividade fixa PEI quando aplicável (ex: TUTORIA, CLUBES, ELETIVAS, ALMOÇO), caso contrário vazio',
                    },
                  },
                },
              },
              warnings: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Avisos sobre células ilegíveis ou observações de leitura.',
              },
            },
          },
        },
      });

      const rawText = (response.text || '').trim();
      if (!rawText) {
        return res.status(422).json({ error: 'Não foi possível extrair conteúdo estruturado deste PDF.' });
      }

      const parsed = JSON.parse(rawText);
      const entries = Array.isArray(parsed.entries)
        ? parsed.entries.filter(
            (e: any) =>
              e &&
              Number(e.dayOfWeek) >= 1 &&
              Number(e.dayOfWeek) <= 5 &&
              Number(e.periodNumber) >= 1 &&
              Number(e.periodNumber) <= 12 &&
              String(e.rawClassName || '').trim().length > 0 &&
              (String(e.discipline || '').trim().length > 0 || String(e.fixedLabel || '').trim().length > 0)
          )
        : [];

      return res.json({
        entries,
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
      });
    } catch (err: any) {
      console.error('Erro ao processar upload de horário em PDF:', err);
      const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      const msg =
        status === 429
          ? 'Limite de requisições da API atingido ao ler o PDF. Aguarde alguns instantes ou importe o arquivo em formato Excel (.xlsx).'
          : err?.message || 'Erro ao interpretar o arquivo PDF do horário.';
      return res.status(status).json({ error: msg });
    }
  });

  // --- IMPORTAÇÃO DE CALENDÁRIO LETIVO SED VIA PDF (EXTRAÇÃO ESTRITA SEM ALUCINAÇÃO) ---
  app.post('/api/calendar/import-pdf', async (req, res) => {
    try {
      const { fileBase64, fileName, targetYear } = req.body || {};

      if (!fileBase64 || typeof fileBase64 !== 'string') {
        return res.status(400).json({ error: 'Arquivo PDF do calendário não recebido ou inválido.' });
      }

      const cleanBase64 = fileBase64.replace(/^data:application\/pdf;base64,/i, '').trim();
      if (!cleanBase64) {
        return res.status(400).json({ error: 'Conteúdo Base64 do PDF está vazio.' });
      }

      const ai = getGeminiClient();
      if (!ai) {
        return res.status(500).json({
          error: 'Serviço de leitura de PDF indisponível no servidor. Verifique a chave de API configurada no ambiente.',
        });
      }

      const yearHint = Number(targetYear) || new Date().getFullYear() || 2026;

      const extractionPrompt = `Analise o arquivo PDF do Calendário Escolar da SED (Secretaria Escolar Digital / SEDUC-SP) em anexo ("${fileName || 'calendario_sed.pdf'}") e extraia com precisão o ano letivo, as datas dos bimestres e TODOS os feriados, recessos, férias, sábados letivos, reposições, conselhos de classe e reuniões pedagógicas/planejamentos constantes no documento.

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
                    id: {
                      type: Type.STRING,
                      description: 'Identificador do bimestre: 1B, 2B, 3B ou 4B',
                    },
                    name: {
                      type: Type.STRING,
                      description: 'Nome do bimestre (ex: 1º Bimestre)',
                    },
                    startDate: {
                      type: Type.STRING,
                      description: 'Data de início YYYY-MM-DD',
                    },
                    endDate: {
                      type: Type.STRING,
                      description: 'Data de término YYYY-MM-DD',
                    },
                  },
                },
              },
              events: {
                type: Type.ARRAY,
                description: 'Lista de feriados, recessos, férias, sábados letivos, conselhos e reuniões pedagógicas extraídos do PDF',
                items: {
                  type: Type.OBJECT,
                  properties: {
                    date: {
                      type: Type.STRING,
                      description: 'Data inicial no formato YYYY-MM-DD',
                    },
                    endDate: {
                      type: Type.STRING,
                      description: 'Data final YYYY-MM-DD quando for período, ou string vazia se for dia único',
                    },
                    title: {
                      type: Type.STRING,
                      description: 'Descrição fiel do evento conforme consta no calendário',
                    },
                    type: {
                      type: Type.STRING,
                      description: 'Um de: feriado, recesso, ferias, sabado_letivo, reposicao, conselho_classe, reuniao_pedagogica',
                    },
                    countsAsSchoolDay: {
                      type: Type.BOOLEAN,
                      description: 'true se conta como dia letivo para estudantes, false se dia não letivo',
                    },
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

      return res.json({
        year: Number(parsed.year) >= 2020 && Number(parsed.year) <= 2035 ? Number(parsed.year) : yearHint,
        bimesters,
        events,
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
      });
    } catch (err: any) {
      console.error('Erro ao processar upload de calendário SED em PDF:', err);
      const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      const msg =
        status === 429
          ? 'Limite de requisições da API atingido ao ler o PDF do calendário. Aguarde alguns instantes e tente novamente.'
          : err?.message || 'Erro ao interpretar o arquivo PDF do calendário SED.';
      return res.status(status).json({ error: msg });
    }
  });

  // =========================================================================
  // MÓDULO DE PLANEJAMENTO PEDAGÓGICO — EXTRAÇÃO DO GUIA DO CURRÍCULO PRIORIZADO
  // =========================================================================
  const handlePrioritizedCurriculumExtraction = async (
    params: {
      pdfBuffer?: Buffer;
      pdfBase64?: string;
      textContent?: string;
      fileName: string;
      anoLetivo?: any;
      bimestre?: any;
      anoSerie?: any;
      componenteCurricular?: any;
    },
    res: express.Response
  ) => {
    syncDailyQuota();
    const yearHint = Number(params.anoLetivo) || new Date().getFullYear();
    const bimHint = String(params.bimestre || '').trim();
    const serieHint = String(params.anoSerie || '').trim();
    const compHint = String(params.componenteCurricular || '').trim();

    let tempPdfPath: string | null = null;
    let uploadedGeminiFileName: string | null = null;
    let aiRef: GoogleGenAI | null = null;

    try {
      const {
        pdfBuffer,
        pdfBase64,
        textContent,
        fileName = 'guia-curriculo-priorizado.pdf',
      } = params;

      const hasPdfBuffer = Buffer.isBuffer(pdfBuffer) && pdfBuffer.length > 0;
      const hasPdfBase64 = typeof pdfBase64 === 'string' && pdfBase64.trim().length > 0;
      const hasText = typeof textContent === 'string' && textContent.trim().length > 0;

      if (!hasPdfBuffer && !hasPdfBase64 && !hasText) {
        return res.status(400).json({ error: 'Envie um arquivo PDF ou planilha/texto do Guia do Currículo Priorizado.' });
      }

      if (quotaTracker.isBlockedUntilNextDay) {
        return res.status(429).json({
          error: quotaTracker.blockedReason || 'Cota diária da IA atingida hoje. Tente novamente amanhã às 00:00 ou preencha a base manualmente.',
        });
      }

      const ai = getGeminiClient();
      aiRef = ai;
      if (!ai) {
        return res.status(503).json({
          error: 'Serviço de leitura inteligente indisponível no momento. Você ainda pode cadastrar os itens manualmente na tela de revisão.',
        });
      }

      let resolvedText = hasText ? String(textContent) : '';
      let effectiveSerieHint = serieHint;
      let effectiveBimHint = bimHint;
      let effectiveCompHint = compHint;
      let effectiveYearHint = yearHint;
      const autoWarnings: string[] = [];

      let effectivePdfBuf: Buffer | null = null;
      if (hasPdfBuffer && pdfBuffer) {
        effectivePdfBuf = pdfBuffer;
      } else if (hasPdfBase64 && pdfBase64) {
        const cleanBase64 = String(pdfBase64)
          .replace(/^data:application\/pdf;base64,/i, '')
          .trim();
        effectivePdfBuf = Buffer.from(cleanBase64, 'base64');
      }

      // Otimização nativa (100% local, sem IA e sem consumo de créditos) para PDFs oficiais SEDUC-SP com texto selecionável:
      let useMultimodalPdf = false;
      if (effectivePdfBuf && effectivePdfBuf.length > 0) {
        if (effectivePdfBuf.length > 50 * 1024 * 1024) {
          return res.status(413).json({
            error: 'O PDF excede o limite de 50 MB. Tente enviar o recorte do bimestre/série ou uma planilha.',
          });
        }

        try {
          const indexed = await indexPrioritizedCurriculumPdf(effectivePdfBuf, fileName);
          if (!indexed.isScanned && indexed.totalChars > 300) {
            const nativeResult = extractSeducSliceNatively(
              indexed,
              serieHint,
              bimHint,
              params.anoLetivo ? yearHint : undefined,
              compHint || undefined
            );
            if (nativeResult.aulas.length > 0 || nativeResult.aprendizagensEssenciais.length > 0) {
              return res.json(nativeResult);
            }
            // Se for um PDF não padronizado (sem tabelas SEDUC reconhecidas), tenta extração por texto com IA
            const slicePayload = buildSliceTextPayload(indexed, serieHint, bimHint);
            resolvedText = slicePayload.text;
            if (!effectiveSerieHint && slicePayload.resolvedSerie) effectiveSerieHint = slicePayload.resolvedSerie;
            if (!effectiveBimHint && slicePayload.resolvedBimestre) effectiveBimHint = slicePayload.resolvedBimestre;
            if (!effectiveCompHint && indexed.componenteCurricular) effectiveCompHint = indexed.componenteCurricular;
            if (!params.anoLetivo && indexed.anoLetivo) effectiveYearHint = indexed.anoLetivo;
          } else {
            useMultimodalPdf = true;
          }
        } catch (indexErr: any) {
          console.warn('Falha ao indexar texto nativo do PDF, usando fallback multimodal:', indexErr?.message || indexErr);
          useMultimodalPdf = true;
        }
      }

      const extractionPrompt = `Analise o recorte oficial do documento "Guia do Currículo Priorizado" da SEDUC-SP (arquivo: ${fileName}) e extraia TODOS os dados estruturados encontrados no material.
Contexto alvo (mantenha estritamente o recorte desta Série e Bimestre):
- Ano Letivo: ${effectiveYearHint}
- Bimestre: ${effectiveBimHint || 'identificar no documento (1B, 2B, 3B ou 4B)'}
- Ano/Série: ${effectiveSerieHint || 'identificar no documento (ex: 7º Ano, 9º Ano, 1ª Série EM)'}
- Componente Curricular: ${effectiveCompHint || 'identificar no documento (ex: História, Matemática, Língua Portuguesa)'}

REGRAS ESTRITAS DE EXTRAÇÃO (ESTRUTURA SEDUC-SP):
1. SEÇÃO 1 (Páginas de Aprendizagens Essenciais - AE):
   - "aprendizagensEssenciais": extraia cada AE (código ex: "AE1", "AE2" e a descrição completa).
   - "habilidadesPrevias": extraia os códigos e descrições listados em "Conhecimentos Prévios" (marque apoioInstrumental: true quando forem habilidades de anos anteriores).
   - "habilidadesCurriculoPaulista": extraia a "Habilidade priorizada" e as "Habilidades Relacionadas" (código ex: EF07HI01 e descrição quando presente).
   - "livroEstudanteRef" das aulas: associe a referência de "Livro do Estudante" (ex: "Volume 1: p.10-27") às aulas correspondentes de cada AE.
2. SEÇÃO 2 (Escopo-Sequência):
   - "aulas": extraia TODAS as aulas do bimestre em ordem (numero "01", "02"..., titulo exatamente como na coluna Aula — preservando "Aula Complementar" quando houver —, conteudo da coluna Conteúdo, objetivos da coluna Objetivos de aprendizagem, habilidadePaulista da coluna Habilidades).
   - "temasBimestre": sintetize em tópicos curtos os temas principais das aulas do bimestre.
3. SEÇÃO 3 (Prova Paulista — "Matriz Prova Paulista", "Farol Prova Paulista" ou qualquer indicação referente à Prova Paulista — e "De Olho no SARESP"):
   - Em qualquer seção/tabela referente à **Prova Paulista** (seja intitulada "Matriz Prova Paulista", "Farol Prova Paulista", "Farol da Prova Paulista" ou "De Olho na Prova Paulista"), identifique as aulas/habilidades vinculadas e os descritores, níveis, grupos (Grupo 1/2/3) ou indicadores do Farol.
   - Para CADA aula vinculada, marque "cobrancaProvaPaulista": true e preencha "descritorProvaPaulista" resumindo objetivamente as informações da Prova Paulista.
   - Se a seção "De Olho no SARESP" trouxer descritores concretos (não apenas "Em desenvolvimento"), marque "cobrancaSaresp": true e preencha "descritorSaresp" nas aulas da respectiva AE.
4. FIDELIDADE ABSOLUTA: Não invente aulas, descritores ou códigos que não existam no texto enviado. Se algum campo não estiver presente (ou estiver "Em desenvolvimento"), deixe vazio ("" ou false).`;

      const parts: any[] = [];
      if (useMultimodalPdf && effectivePdfBuf && effectivePdfBuf.length > 0) {
        if (effectivePdfBuf.length > 14 * 1024 * 1024) {
          tempPdfPath = path.join(os.tmpdir(), `eduscope_curr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.pdf`);
          fs.writeFileSync(tempPdfPath, effectivePdfBuf);
          const uploaded = await ai.files.upload({
            file: tempPdfPath,
            config: { mimeType: 'application/pdf', displayName: fileName.slice(0, 100) },
          });
          uploadedGeminiFileName = uploaded.name || null;
          parts.push({
            fileData: {
              fileUri: uploaded.uri,
              mimeType: uploaded.mimeType || 'application/pdf',
            },
          });
        } else {
          parts.push({
            inlineData: {
              mimeType: 'application/pdf',
              data: effectivePdfBuf.toString('base64'),
            },
          });
        }
      }

      if (resolvedText.trim().length > 0) {
        parts.push({
          text: `CONTEÚDO EXTRAÍDO DO ARQUIVO (${fileName}):\n${resolvedText.slice(0, 120000)}`,
        });
      }
      parts.push({ text: extractionPrompt });

      const curriculumResponseSchema = {
        type: Type.OBJECT,
        properties: {
          anoLetivo: { type: Type.INTEGER, description: 'Ano letivo (ex: 2026, 2027)' },
          bimestre: { type: Type.STRING, description: 'Um de: 1B, 2B, 3B, 4B' },
          anoSerie: { type: Type.STRING, description: 'Ano/Série (ex: 7º Ano, 9º Ano, 1ª Série EM)' },
          componenteCurricular: { type: Type.STRING, description: 'Componente curricular (ex: História, Matemática)' },
          aprendizagensEssenciais: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                codigo: { type: Type.STRING },
                descricao: { type: Type.STRING },
              },
            },
          },
          habilidadesPrevias: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                codigo: { type: Type.STRING },
                descricao: { type: Type.STRING },
                apoioInstrumental: { type: Type.BOOLEAN },
              },
            },
          },
          habilidadesCurriculoPaulista: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                codigo: { type: Type.STRING },
                descricao: { type: Type.STRING },
              },
            },
          },
          temasBimestre: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          aulas: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                numero: { type: Type.STRING, description: 'Número da aula com 2 dígitos (ex: 01, 02)' },
                titulo: { type: Type.STRING },
                conteudo: { type: Type.STRING },
                objetivos: { type: Type.STRING },
                habilidadePaulista: { type: Type.STRING },
                cobrancaSaresp: { type: Type.BOOLEAN },
                descritorSaresp: { type: Type.STRING },
                cobrancaSaeb: { type: Type.BOOLEAN },
                descritorSaeb: { type: Type.STRING },
                cobrancaProvaPaulista: { type: Type.BOOLEAN },
                descritorProvaPaulista: { type: Type.STRING },
                recursosSugeridos: { type: Type.STRING },
                livroEstudanteRef: { type: Type.STRING },
              },
            },
          },
          warnings: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
      };

      const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
      let response: any = null;
      let lastError: any = null;
      for (const model of candidateModels) {
        try {
          const modelConfig: any = {
            systemInstruction:
              'Você é um especialista em Currículo Paulista (SEDUC-SP) e extrator estruturado de documentos pedagógicos. Retorne estritamente JSON fiel ao documento enviado.',
            responseMimeType: 'application/json',
            seed: 42,
            responseSchema: curriculumResponseSchema,
          };
          if (model === 'gemini-4-hydrogen') {
            modelConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
          }
          response = await ai.models.generateContent({
            model,
            contents: { parts },
            config: modelConfig,
          });
          break;
        } catch (err: any) {
          lastError = err;
          console.warn(`Extração de Currículo Priorizado com '${model}' falhou:`, err?.message || err);
        }
      }

      if (!response) {
        throw lastError || new Error('Não foi possível processar o documento.');
      }

      quotaTracker.requestsToday++;
      const rawText = (response.text || '').trim();
      if (!rawText) {
        return res.status(422).json({ error: 'O documento foi lido, mas não retornou estrutura curricular válida.' });
      }

      const parsed = JSON.parse(rawText);
      const validBim = new Set(['1B', '2B', '3B', '4B']);
      const detectedBim = String(parsed.bimestre || effectiveBimHint || '1B').trim().toUpperCase();
      const safeBim = validBim.has(detectedBim)
        ? detectedBim
        : validBim.has(effectiveBimHint.toUpperCase())
          ? effectiveBimHint.toUpperCase()
          : '1B';

      const normalizeSkills = (arr: any[]) =>
        Array.isArray(arr)
          ? arr
              .filter(item => item && (String(item.codigo || '').trim() || String(item.descricao || '').trim()))
              .map(item => ({
                codigo: String(item.codigo || '').trim(),
                descricao: String(item.descricao || '').trim(),
                ...(item.apoioInstrumental ? { apoioInstrumental: true } : {}),
              }))
          : [];

      const aulas = Array.isArray(parsed.aulas)
        ? parsed.aulas
            .filter((a: any) => a && (String(a.titulo || '').trim() || String(a.conteudo || '').trim()))
            .map((a: any, idx: number) => ({
              numero: String(a.numero || String(idx + 1).padStart(2, '0')).trim().padStart(2, '0'),
              titulo: String(a.titulo || '').trim(),
              conteudo: String(a.conteudo || a.titulo || '').trim(),
              objetivos: String(a.objetivos || '').trim(),
              habilidadePaulista: String(a.habilidadePaulista || '').trim(),
              cobrancaSaresp: Boolean(a.cobrancaSaresp || String(a.descritorSaresp || '').trim()),
              descritorSaresp: String(a.descritorSaresp || '').trim(),
              cobrancaSaeb: Boolean(a.cobrancaSaeb || String(a.descritorSaeb || '').trim()),
              descritorSaeb: String(a.descritorSaeb || '').trim(),
              cobrancaProvaPaulista: Boolean(a.cobrancaProvaPaulista || String(a.descritorProvaPaulista || '').trim()),
              descritorProvaPaulista: String(a.descritorProvaPaulista || '').trim(),
              recursosSugeridos: String(a.recursosSugeridos || '').trim(),
              livroEstudanteRef: String(a.livroEstudanteRef || '').trim(),
            }))
        : [];

      const temasBimestre = Array.isArray(parsed.temasBimestre)
        ? parsed.temasBimestre.map((t: any) => String(t || '').trim()).filter(Boolean)
        : aulas.map((a: any) => a.conteudo || a.titulo).filter(Boolean);

      return res.json({
        anoLetivo:
          Number(parsed.anoLetivo) >= 2020 && Number(parsed.anoLetivo) <= 2035
            ? Number(parsed.anoLetivo)
            : effectiveYearHint,
        bimestre: safeBim,
        anoSerie: String(effectiveSerieHint || parsed.anoSerie || '').trim(),
        componenteCurricular: String(effectiveCompHint || parsed.componenteCurricular || '').trim(),
        aprendizagensEssenciais: normalizeSkills(parsed.aprendizagensEssenciais),
        habilidadesPrevias: normalizeSkills(parsed.habilidadesPrevias),
        habilidadesCurriculoPaulista: normalizeSkills(parsed.habilidadesCurriculoPaulista),
        temasBimestre,
        aulas,
        warnings: [...autoWarnings, ...(Array.isArray(parsed.warnings) ? parsed.warnings : [])],
      });
    } catch (err: any) {
      console.error('Erro ao extrair Guia do Currículo Priorizado:', err);
      const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      const rawMsg = String(err?.message || '');
      const msg =
        status === 402 || /402|prepayment|credits are depleted|billing/i.test(rawMsg)
          ? 'Os créditos da API externa estão esgotados para leitura de PDF escaneado/planilha. Envie o PDF oficial com texto selecionável da SEDUC-SP (leitura 100% local e gratuita) ou cadastre manualmente.'
          : status === 429
            ? 'Limite de requisições da API atingido. Aguarde alguns instantes ou utilize a leitura local de PDF.'
            : rawMsg || 'Erro ao interpretar o arquivo do Guia do Currículo Priorizado.';
      return res.status(status).json({ error: msg });
    } finally {
      if (tempPdfPath) {
        try { fs.unlinkSync(tempPdfPath); } catch {}
      }
      if (uploadedGeminiFileName && aiRef) {
        try { await aiRef.files.delete({ name: uploadedGeminiFileName }); } catch {}
      }
    }
  };

  // Cache temporário em memória para PDFs grandes (80–200 páginas) indexados em segundos,
  // evitando reenvio do arquivo a cada bimestre/série extraído em lote.
  const indexedPdfCache = new Map<string, IndexedCurriculumPdf>();
  const PDF_CACHE_TTL_MS = 25 * 60 * 1000;
  const PDF_CACHE_MAX_ENTRIES = 10;

  function pruneIndexedPdfCache() {
    const now = Date.now();
    for (const [token, entry] of indexedPdfCache.entries()) {
      if (now - entry.indexedAtMs > PDF_CACHE_TTL_MS) {
        indexedPdfCache.delete(token);
      }
    }
    while (indexedPdfCache.size > PDF_CACHE_MAX_ENTRIES) {
      const oldestKey = indexedPdfCache.keys().next().value;
      if (!oldestKey) break;
      indexedPdfCache.delete(oldestKey);
    }
  }

  // Etapa 1 (ultra-rápida, 100% local, sem chamar IA): indexa todas as páginas de um PDF SEDUC-SP e retorna
  // todas as combinações (Ano/Série × Bimestre) detectadas para revisão manual ou pré-validação em lote.
  // Suporta ?stream=1 (NDJSON) para enviar progresso real página a página ao navegador.
  app.post(
    '/api/planning/inspect-curriculum-pdf',
    express.raw({ type: '*/*', limit: '50mb' }),
    async (req: express.Request, res: express.Response) => {
      const wantStream = String(req.query.stream || '') === '1';
      try {
        const pdfBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (pdfBuffer.length === 0) {
          return res.status(400).json({ error: 'Arquivo PDF vazio ou não recebido pelo servidor.' });
        }
        if (pdfBuffer.length > 50 * 1024 * 1024) {
          return res.status(413).json({ error: 'O PDF excede o limite de 50 MB.' });
        }

        const fileName = String(req.query.fileName || 'guia-curriculo-priorizado.pdf');

        if (wantStream) {
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('X-Accel-Buffering', 'no');
          if (typeof (res as any).flushHeaders === 'function') {
            (res as any).flushHeaders();
          }
        }

        const indexed = await indexPrioritizedCurriculumPdf(
          pdfBuffer,
          fileName,
          wantStream
            ? evt => {
                if (!res.writableEnded) {
                  res.write(`${JSON.stringify({ type: 'progress', ...evt })}\n`);
                }
              }
            : undefined
        );

        pruneIndexedPdfCache();
        const pdfToken = `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        indexedPdfCache.set(pdfToken, indexed);

        const payload = {
          pdfToken,
          fileName: indexed.fileName,
          totalPages: indexed.totalPages,
          totalChars: indexed.totalChars,
          isScanned: indexed.isScanned,
          componenteCurricular: indexed.componenteCurricular,
          anoLetivo: indexed.anoLetivo,
          etapa: indexed.etapa,
          parseDurationMs: indexed.parseDurationMs,
          slices: indexed.slices,
        };

        if (wantStream) {
          if (!res.writableEnded) {
            res.write(`${JSON.stringify({ type: 'done', data: payload })}\n`);
            res.end();
          }
          return;
        }

        return res.json(payload);
      } catch (err: any) {
        console.error('Erro ao inspecionar PDF do Currículo Priorizado:', err);
        const message = err?.message || 'Não foi possível ler a estrutura de páginas deste PDF.';
        if (wantStream && res.headersSent) {
          if (!res.writableEnded) {
            res.write(`${JSON.stringify({ type: 'error', error: message })}\n`);
            res.end();
          }
          return;
        }
        return res.status(500).json({ error: message });
      }
    }
  );

  // Etapa 2 (instantânea, 100% local e sem IA): extrai 1 recorte (Ano/Série × Bimestre) diretamente
  // das tabelas e coordenadas do PDF em cache para revisão manual ou publicação em lote.
  app.post('/api/planning/extract-curriculum-slice', async (req: express.Request, res: express.Response) => {
    try {
      const { pdfToken, anoSerie, bimestre, anoLetivo, componenteCurricular } = req.body || {};
      pruneIndexedPdfCache();
      const indexed = pdfToken ? indexedPdfCache.get(String(pdfToken)) : undefined;
      if (!indexed) {
        return res.status(404).json({
          error: 'A sessão de leitura deste PDF expirou. Selecione o arquivo novamente.',
        });
      }

      // Renova TTL enquanto o usuário estiver revisando ou importando em lote
      indexed.indexedAtMs = Date.now();

      const extracted = extractSeducSliceNatively(
        indexed,
        anoSerie ? String(anoSerie) : undefined,
        bimestre ? String(bimestre) : undefined,
        anoLetivo ? Number(anoLetivo) : undefined,
        componenteCurricular ? String(componenteCurricular) : undefined
      );

      return res.json(extracted);
    } catch (err: any) {
      console.error('Erro ao extrair recorte nativo do PDF:', err);
      return res.status(500).json({
        error: err?.message || 'Não foi possível extrair os dados deste recorte do PDF.',
      });
    }
  });

  // Rota binária direta para PDF (evita FileReader/Base64 no navegador e suporta arquivos maiores)
  app.post(
    '/api/planning/parse-prioritized-curriculum-pdf',
    express.raw({ type: '*/*', limit: '50mb' }),
    async (req: express.Request, res: express.Response) => {
      const pdfBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      return handlePrioritizedCurriculumExtraction(
        {
          pdfBuffer,
          fileName: String(req.query.fileName || 'guia-curriculo-priorizado.pdf'),
          anoLetivo: req.query.anoLetivo,
          bimestre: req.query.bimestre,
          anoSerie: req.query.anoSerie,
          componenteCurricular: req.query.componenteCurricular,
        },
        res
      );
    }
  );

  // Rota binária 100% local (sem IA) para extrair 1 aula do Material Digital (SEDUC-SP) em PDF
  app.post(
    '/api/planning/parse-material-digital',
    express.raw({ type: '*/*', limit: '50mb' }),
    async (req: express.Request, res: express.Response) => {
      try {
        const pdfBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (pdfBuffer.length === 0) {
          return res.status(400).json({ error: 'Arquivo PDF do Material Digital vazio ou não recebido.' });
        }
        if (pdfBuffer.length > 50 * 1024 * 1024) {
          return res.status(413).json({ error: 'O arquivo PDF excede o limite de 50 MB.' });
        }

        const fileName = String(req.query.fileName || 'material-digital.pdf').slice(0, 240);
        const folderPath = String(req.query.folderPath || '').slice(0, 300);
        const hints = {
          anoSerie: req.query.anoSerie ? String(req.query.anoSerie).slice(0, 40) : undefined,
          bimestre: req.query.bimestre ? String(req.query.bimestre).slice(0, 20) : undefined,
          componenteCurricular: req.query.componenteCurricular
            ? String(req.query.componenteCurricular).slice(0, 80)
            : undefined,
          aulaNumero: req.query.aulaNumero ? String(req.query.aulaNumero).slice(0, 10) : undefined,
        };

        const slides = await extractPdfSlidesForMaterialDigital(pdfBuffer);
        const parsed = parseMaterialDigitalFromSlides(slides, fileName, folderPath, hints);

        return res.json({
          success: true,
          ...parsed,
        });
      } catch (err: any) {
        console.error('Erro ao processar PDF do Material Digital:', err);
        return res.status(500).json({
          error: err?.message || 'Não foi possível extrair os slides deste PDF do Material Digital.',
        });
      }
    }
  );

  // Rota JSON para Excel/CSV/texto (ou base64)
  app.post('/api/planning/parse-prioritized-curriculum', async (req: express.Request, res: express.Response) => {
    const body = req.body || {};
    return handlePrioritizedCurriculumExtraction(
      {
        pdfBase64: body.pdfBase64,
        textContent: body.textContent,
        fileName: body.fileName || 'guia-curriculo-priorizado.pdf',
        anoLetivo: body.anoLetivo,
        bimestre: body.bimestre,
        anoSerie: body.anoSerie,
        componenteCurricular: body.componenteCurricular,
      },
      res
    );
  });

  // Assistente opcional de rascunho pedagógico baseado exclusivamente nos dados do Currículo Priorizado
  const buildFallbackPlanningDraft = (docType: string, contexto: Record<string, any>) => {
    const componente = String(contexto?.componenteCurricular || 'componente curricular').trim();
    const serie = String(contexto?.anoSerie || contexto?.turmaNome || 'turma').trim();
    const bimestre = String(contexto?.bimestre || 'bimestre').trim();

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
  };

  app.post('/api/planning/assist-draft', async (req: express.Request, res: express.Response) => {
    syncDailyQuota();
    const { docType, contexto, allowAi } = req.body || {};
    if (!docType || !contexto) {
      return res.status(400).json({ error: 'Tipo de documento e contexto curricular são obrigatórios.' });
    }
    if (!['plano_aula_quinzenal', 'plano_ensino'].includes(docType)) {
      return res.status(400).json({ error: 'Tipo de documento inválido para rascunho assistido.' });
    }

    const sendFallback = () =>
      res.json({
        success: true,
        mode: 'curricular_padrao',
        draft: buildFallbackPlanningDraft(docType, contexto),
      });

    // Padrão 100% local (custo zero): só chama a API de IA se a escola tiver o plano de IA liberado pelo Master
    if (allowAi !== true) {
      return sendFallback();
    }

    try {
      if (quotaTracker.isBlockedUntilNextDay || quotaTracker.requestsToday >= quotaTracker.maxFreeRequestsPerDay) {
        return sendFallback();
      }

      const ai = getGeminiClient();
      if (!ai) {
        return sendFallback();
      }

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

      if (docType === 'plano_aula_quinzenal') {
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

      const response = await callGeminiGenerateContent(ai, prompt, {
        systemInstruction: pedagogicalSystemInstruction,
        responseMimeType: 'application/json',
        responseSchema,
      });

      quotaTracker.requestsToday++;
      const parsed = JSON.parse((response.text || '{}').trim());
      return res.json({ success: true, mode: 'ia', draft: parsed });
    } catch (err: any) {
      console.warn('Assistente de planejamento recorreu ao gerador curricular local:', err?.status || err?.message || err);
      return sendFallback();
    }
  });

  // --- VITE MIDDLEWARE SETUP ---
  if (process.env.NODE_ENV !== 'production') {
    // Como o HMR está desabilitado neste ambiente, servimos um stub leve de /@vite/client
    // que preserva a injeção de CSS (updateStyle/removeStyle) e createHotContext sem abrir WebSocket.
    app.get('/@vite/client', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(`
const sheetsMap = new Map();
let lastInsertedStyle;
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return \`\${pathname}?\${queryToInject}\${search ? '&' + search.slice(1) : ''}\${hash || ''}\`;
}
export class ErrorOverlay extends HTMLElement {}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
`);
    });

    const vitePromise = createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });

    app.use((req, res, next) => {
      vitePromise
        .then(vite => vite.middlewares(req, res, next))
        .catch(next);
    });

    const httpServer = app.listen(PORT, HOST, () => {
      console.log(`[Busca Ativa Escolar] Servidor rodando em http://localhost:${PORT}`);
    });

    httpServer.on('error', (err) => {
      console.error('Erro ao iniciar servidor HTTP:', err);
      process.exit(1);
    });

    const shutdown = () => {
      httpServer.close(() => {
        vitePromise
          .then(vite => vite.close())
          .catch(() => {})
          .finally(() => process.exit(0));
      });
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);

    await vitePromise;
    return;
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`[Busca Ativa Escolar] Servidor rodando em http://localhost:${PORT}`);
  });

  httpServer.on('error', (err) => {
    console.error('Erro ao iniciar servidor HTTP:', err);
    process.exit(1);
  });
}

startServer().catch(err => {
  console.error('Falha crítica ao iniciar servidor:', err);
  process.exit(1);
});
