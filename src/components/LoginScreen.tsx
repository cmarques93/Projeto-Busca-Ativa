import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  School,
  ShieldCheck,
  AlertCircle,
  LogOut,
  CheckCircle2,
  Loader2,
  Mail,
  Clock,
  RefreshCw,
  UserPlus,
  Building2,
  User,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  UserAccount,
  UserSession,
  School as SchoolType,
  getSchoolAcademicCycle,
  normalizeEmail,
} from '../types';
import { storageService, getRoleLabel } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';
import { registrarAuditoria } from '../lib/auditService';
import {
  signInWithGoogle,
  signOutFirebase,
  getConnectedFirestoreDatabaseId,
} from '../lib/firebase';
import { DEFAULT_SCHOOL_ID } from '../data/fallbackData';

const DEFAULT_SCHOOL_DISPLAY_NAME = 'EE Professor Arlindo Silvestre';

interface LoginErrorDiagnostic {
  message: string;
  emailRead: string;
  databaseId: string;
  stage: string;
  errorCode?: string;
  payloadJson?: string;
}

type LoginViewMode = 'signin' | 'request_form' | 'pending_review';

interface LoginScreenProps {
  onLoginSuccess: (session: UserSession) => void;
  firebaseUser?: FirebaseUser | null;
  authReady?: boolean;
  schools?: SchoolType[];
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  onLoginSuccess,
  firebaseUser = null,
  authReady = true,
  schools: schoolsProp,
}) => {
  const [viewMode, setViewMode] = useState<LoginViewMode>('signin');
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [validatingAccess, setValidatingAccess] = useState(false);
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [errorDiagnostic, setErrorDiagnostic] = useState<LoginErrorDiagnostic | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  // Estado do formulário "Solicitar Acesso à Unidade Escolar" (Caso C)
  const [requestName, setRequestName] = useState('');
  const [requestSchoolId, setRequestSchoolId] = useState(DEFAULT_SCHOOL_ID);

  // Estado da tela "Solicitação em Análise" (Caso B)
  const [pendingAccount, setPendingAccount] = useState<UserAccount | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const validatingUidRef = useRef<string | null>(null);

  const isFirebaseVerified = Boolean(firebaseUser && firebaseUser.emailVerified && firebaseUser.email);
  const verifiedEmail = useMemo(
    () => normalizeEmail(firebaseUser?.email || '').trim().toLowerCase(),
    [firebaseUser?.email]
  );

  // Lista local de escolas disponíveis para o seletor (sem consultar /schools no Firestore antes da aprovação)
  const availableSchools = useMemo(() => {
    const source =
      schoolsProp && schoolsProp.length > 0 ? schoolsProp : storageService.getSchools();
    const map = new Map<string, { id: string; name: string }>();

    map.set(DEFAULT_SCHOOL_ID, {
      id: DEFAULT_SCHOOL_ID,
      name: DEFAULT_SCHOOL_DISPLAY_NAME,
    });

    for (const s of source) {
      if (!s || !s.id || s.active === false) continue;
      const cleanName = (s.name || '').trim();
      if (s.id === DEFAULT_SCHOOL_ID) {
        map.set(DEFAULT_SCHOOL_ID, {
          id: DEFAULT_SCHOOL_ID,
          name:
            cleanName && cleanName !== 'Unidade Escolar Principal'
              ? cleanName
              : DEFAULT_SCHOOL_DISPLAY_NAME,
        });
      } else {
        map.set(s.id, {
          id: s.id,
          name: cleanName || s.id,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.id === DEFAULT_SCHOOL_ID) return -1;
      if (b.id === DEFAULT_SCHOOL_ID) return 1;
      return a.name.localeCompare(b.name, 'pt-BR');
    });
  }, [schoolsProp]);

  const resolveSchoolDisplayName = (schoolId?: string): string => {
    const id = schoolId || DEFAULT_SCHOOL_ID;
    const found = availableSchools.find(s => s.id === id);
    if (found) return found.name;
    if (id === DEFAULT_SCHOOL_ID) return DEFAULT_SCHOOL_DISPLAY_NAME;
    return id;
  };

  const buildDiagnostic = (
    message: string,
    emailRead: string,
    stage: string,
    errorCode?: string,
    payloadJson?: string
  ): LoginErrorDiagnostic => ({
    message,
    emailRead: emailRead || '(não informado pelo Google)',
    databaseId: getConnectedFirestoreDatabaseId(),
    stage,
    errorCode,
    payloadJson,
  });

  const completeAuthorizedSignIn = async (fbUser: FirebaseUser, isManualStatusRefresh = false) => {
    const rawEmail = (fbUser.email || '').trim();
    const normalizedEmail = normalizeEmail(rawEmail).trim().toLowerCase();
    if (!fbUser.uid || !normalizedEmail) {
      await signOutFirebase().catch(() => {});
      setViewMode('signin');
      setPendingAccount(null);
      setErrorDiagnostic(
        buildDiagnostic(
          'Não foi possível validar o e-mail verificado da conta Google.',
          rawEmail || '(vazio)',
          'validação do e-mail Google',
          'invalid-email'
        )
      );
      return;
    }

    if (isManualStatusRefresh) {
      setRefreshingStatus(true);
      setStatusFeedback(null);
    } else {
      setValidatingAccess(true);
      setInfoMessage('Consultando situação do cadastro...');
    }
    setErrorDiagnostic(null);

    let activeStage = 'leitura do cadastro em users/{uid}';

    try {
      // Consulta direta getDoc(doc(db, 'users', user.uid))
      const resolution = await firestoreService.resolveGoogleUserLogin(
        fbUser.uid,
        rawEmail,
        fbUser.displayName,
        fbUser.photoURL
      );

      // Caso B — Documento existe e está pendente ou inativo
      if (resolution.status === 'pending' && resolution.pendingUser) {
        setInfoMessage(null);
        setPendingAccount(resolution.pendingUser);
        setViewMode('pending_review');
        if (isManualStatusRefresh) {
          setStatusFeedback(
            'Sua solicitação continua em análise. Assim que a gestão ou o Master aprovar seu acesso, clique novamente em Atualizar Status.'
          );
        }
        return;
      }

      // Caso C — Documento /users/{uid} ainda não existe: exibe formulário "Solicitar Acesso à Unidade Escolar"
      if (resolution.status === 'needs_request') {
        setInfoMessage(null);
        setPendingAccount(null);
        setRequestName((fbUser.displayName || '').trim());
        setRequestSchoolId(DEFAULT_SCHOOL_ID);
        setViewMode('request_form');
        return;
      }

      // Erro de consulta/permissão (inclusive falha ao vincular pré-cadastro encontrado)
      if (resolution.status !== 'authorized' || !resolution.user) {
        setInfoMessage(null);
        const failedStage = resolution.stageLabel || activeStage;
        const payloadJson = resolution.diagnosticPayload
          ? JSON.stringify(resolution.diagnosticPayload)
          : undefined;
        if (resolution.reason === 'permission_denied') {
          setErrorDiagnostic(
            buildDiagnostic(
              resolution.stage === 'auto_link_pre_reg'
                ? `Pré-cadastro encontrado, mas houve falha de permissão ao vincular sua conta Google em users/{uid} (${resolution.errorCode || 'permission-denied'}). Verifique se o arquivo firestore.rules v5 está publicado no Firestore.`
                : `Falha de permissão ao consultar o cadastro no banco de dados (${resolution.errorCode || 'permission-denied'}). Verifique se o arquivo firestore.rules atualizado foi publicado.`,
              rawEmail,
              failedStage,
              resolution.errorCode || 'permission-denied',
              payloadJson
            )
          );
        } else {
          setErrorDiagnostic(
            buildDiagnostic(
              `Falha de conexão ao consultar cadastro no banco (${resolution.errorCode || 'erro de comunicação'}). Tente novamente em instantes.`,
              rawEmail,
              failedStage,
              resolution.errorCode || 'connection-error',
              payloadJson
            )
          );
        }
        return;
      }

      // Caso A — Documento existe e está ativo: libera acesso normalmente à Tela Inicial da escola
      const account = resolution.user;
      const isSuperAdmin = account.role === 'super_admin' || account.isUniversal === true;

      let resolvedSchools: SchoolType[] = storageService.getSchools();
      const preliminarySchoolId = isSuperAdmin
        ? (account.defaultSchoolId ||
            account.schoolId ||
            storageService.getActiveSchoolId() ||
            resolvedSchools[0]?.id ||
            DEFAULT_SCHOOL_ID)
        : (account.schoolId || DEFAULT_SCHOOL_ID);

      const schoolStageLabel = `leitura da escola ${preliminarySchoolId}`;
      activeStage = schoolStageLabel;
      setInfoMessage('Carregando unidade escolar...');

      try {
        if (isSuperAdmin) {
          const cloudSchools = await firestoreService.getSchools();
          if (cloudSchools && cloudSchools.length > 0) {
            resolvedSchools = cloudSchools;
            storageService.setSchools(cloudSchools);
          }
        } else {
          const ownSchool = await firestoreService.getSchoolById(preliminarySchoolId);
          if (ownSchool) {
            resolvedSchools = [ownSchool];
            storageService.setSchools([ownSchool]);
          }
        }
      } catch (schoolErr: any) {
        const sRawCode = String(schoolErr?.code || '').trim();
        const sCode = sRawCode.toLowerCase();
        const sMsg = String(schoolErr?.message || schoolErr || '').toLowerCase();
        if (sCode.includes('permission-denied') || sMsg.includes('missing or insufficient permissions')) {
          setInfoMessage(null);
          setErrorDiagnostic(
            buildDiagnostic(
              `Erro na etapa: leitura da escola ${preliminarySchoolId}. Seu perfil em users/{uid} está ativo, mas não houve permissão para ler /schools/${preliminarySchoolId}.`,
              rawEmail,
              schoolStageLabel,
              sRawCode || 'permission-denied'
            )
          );
          return;
        }
      }

      const targetSchoolId = isSuperAdmin
        ? (account.defaultSchoolId ||
            account.schoolId ||
            storageService.getActiveSchoolId() ||
            resolvedSchools[0]?.id ||
            DEFAULT_SCHOOL_ID)
        : (account.schoolId || DEFAULT_SCHOOL_ID);

      const targetSchool =
        resolvedSchools.find(s => s.id === targetSchoolId) ||
        resolvedSchools[0] ||
        storageService.getActiveSchool(targetSchoolId);

      const cycle = getSchoolAcademicCycle(targetSchool);
      storageService.setActiveSchoolId(targetSchool.id);
      storageService.setActiveAcademicYear(cycle.anoVigente);

      const session: UserSession = {
        id: account.id,
        uid: fbUser.uid,
        username: account.username || normalizedEmail,
        email: normalizedEmail,
        name: account.name || fbUser.displayName || normalizedEmail.split('@')[0],
        role: account.role,
        roleLabel: account.roleLabel || getRoleLabel(account.role),
        baseRole: account.role,
        isMasterAccount: isSuperAdmin || undefined,
        actingAsRole: isSuperAdmin ? 'super_admin' : undefined,
        defaultSchoolId: isSuperAdmin ? (account.defaultSchoolId || undefined) : undefined,
        schoolId: isSuperAdmin ? targetSchool.id : (account.schoolId || targetSchool.id),
        schoolName: targetSchool.name,
        isUniversal: isSuperAdmin || undefined,
        isAeeSpecialist: account.isAeeSpecialist === true ? true : undefined,
        authMethod: 'google_individual',
        googleVerifiedForSensitiveData: true,
        googleAccountEmail: normalizedEmail,
      };

      // Libera o acesso do usuário à Tela Inicial imediatamente
      onLoginSuccess(session);

      // Registro em audit_logs totalmente silencioso em segundo plano após liberar acesso
      const auditSchoolId = isSuperAdmin ? targetSchool.id : (account.schoolId || DEFAULT_SCHOOL_ID);
      void (async () => {
        try {
          await registrarAuditoria(
            'LOGIN_GOOGLE',
            'autenticacao',
            fbUser.uid,
            'Autenticação realizada via Conta Google institucional.',
            {
              schoolId: auditSchoolId,
              userRole: account.role,
              operatorName: session.name,
            }
          );
        } catch {}
      })();
    } catch (err: any) {
      console.error(`Erro ao validar acesso Google [${activeStage}]:`, err);
      setInfoMessage(null);
      const rawCode = String(err?.code || '').trim();
      const lowerCode = rawCode.toLowerCase();
      const lowerMsg = String(err?.message || err || '').toLowerCase();
      if (lowerCode.includes('permission-denied') || lowerMsg.includes('missing or insufficient permissions')) {
        setErrorDiagnostic(
          buildDiagnostic(
            'Falha de permissão ao consultar dados no Firestore (permission-denied). Verifique as regras publicadas.',
            rawEmail,
            activeStage,
            rawCode || 'permission-denied'
          )
        );
      } else {
        setErrorDiagnostic(
          buildDiagnostic(
            `Falha de conexão ao consultar cadastro no banco (${rawCode || 'erro inesperado'}). Tente novamente em instantes.`,
            rawEmail,
            activeStage,
            rawCode || 'unknown-error'
          )
        );
      }
    } finally {
      setValidatingAccess(false);
      setRefreshingStatus(false);
    }
  };

  // Se o navegador já possuir uma sessão Google verificada ativa, consulta /users/{uid} automaticamente
  useEffect(() => {
    if (!authReady || !isFirebaseVerified || !firebaseUser) {
      validatingUidRef.current = null;
      setViewMode('signin');
      setPendingAccount(null);
      setStatusFeedback(null);
      return;
    }
    if (validatingUidRef.current === firebaseUser.uid) return;
    validatingUidRef.current = firebaseUser.uid;
    completeAuthorizedSignIn(firebaseUser);
  }, [authReady, isFirebaseVerified, firebaseUser?.uid]);

  const handleGoogleSignIn = async () => {
    setErrorDiagnostic(null);
    setInfoMessage(null);
    setStatusFeedback(null);
    setGoogleSigningIn(true);
    try {
      const fbUser = await signInWithGoogle();
      if (fbUser && fbUser.emailVerified && fbUser.email) {
        validatingUidRef.current = fbUser.uid;
        await completeAuthorizedSignIn(fbUser);
      } else {
        await signOutFirebase().catch(() => {});
        setErrorDiagnostic(
          buildDiagnostic(
            'Sua conta Google não possui um e-mail verificado válido.',
            fbUser?.email || '(e-mail não verificado)',
            'autenticação com o Google',
            'email-not-verified'
          )
        );
      }
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-blocked') {
        setErrorDiagnostic(
          buildDiagnostic(
            'O navegador bloqueou a janela de login do Google. Permita pop-ups para este site e tente novamente.',
            '(não autenticado)',
            'autenticação com o Google',
            code
          )
        );
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorDiagnostic(
          buildDiagnostic(
            'Login com Google cancelado. Clique novamente para entrar com sua conta.',
            '(cancelado pelo usuário)',
            'autenticação com o Google',
            code
          )
        );
      } else if (code === 'auth/unauthorized-domain') {
        const currentHost = typeof window !== 'undefined' ? window.location.hostname : 'este domínio';
        setErrorDiagnostic(
          buildDiagnostic(
            `O domínio "${currentHost}" ainda não está autorizado no Firebase Authentication. Adicione-o em Firebase Console → Authentication → Configurações → Domínios autorizados.`,
            '(domínio não autorizado)',
            'autenticação com o Google',
            code
          )
        );
      } else {
        setErrorDiagnostic(
          buildDiagnostic(
            err?.message || 'Não foi possível concluir a autenticação com o Google.',
            '(não autenticado)',
            'autenticação com o Google',
            code || 'auth-error'
          )
        );
      }
    } finally {
      setGoogleSigningIn(false);
    }
  };

  const handleSubmitAccessRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !verifiedEmail) return;

    const cleanName = requestName.trim();
    if (cleanName.length < 3) {
      setErrorDiagnostic(
        buildDiagnostic(
          'Informe seu nome completo (mínimo de 3 caracteres) para enviar a solicitação de acesso.',
          verifiedEmail,
          'validação do formulário de solicitação',
          'invalid-name'
        )
      );
      return;
    }

    setSubmittingRequest(true);
    setErrorDiagnostic(null);
    setStatusFeedback(null);

    const normalizedUserEmail = (firebaseUser.email || '').trim().toLowerCase();
    const selectedSchoolId = requestSchoolId || 'ee-arlindo-silvestre';

    try {
      // Executa APENAS setDoc(doc(db, 'users', user.uid), payload) — sem audit_logs e sem leitura de /schools
      const createdPending = await firestoreService.submitAccessRequest({
        uid: firebaseUser.uid,
        name: cleanName,
        email: normalizedUserEmail,
        schoolId: selectedSchoolId,
      });

      setPendingAccount(createdPending);
      setViewMode('pending_review');
      setStatusFeedback('Solicitação enviada com sucesso! Aguarde a aprovação da gestão escolar ou do Master.');
    } catch (err: any) {
      const rawCode = String(err?.code || '').trim();
      const lowerCode = rawCode.toLowerCase();
      const lowerMsg = String(err?.message || err || '').toLowerCase();
      const isPerm =
        lowerCode.includes('permission-denied') ||
        lowerMsg.includes('missing or insufficient permissions');

      const fallbackPayload = {
        id: firebaseUser.uid,
        uid: firebaseUser.uid,
        name: cleanName,
        email: normalizedUserEmail,
        role: 'pendente',
        schoolId: selectedSchoolId,
        active: false,
        ativo: false,
        isUniversal: false,
        isAeeSpecialist: false,
        statusAprovacao: 'pendente',
        anoLetivo: 2027,
        createdAt: new Date().toISOString(),
        lastLogin: new Date().toISOString(),
      };
      const payloadJson = JSON.stringify(err?.diagnosticPayload || fallbackPayload);

      setErrorDiagnostic(
        buildDiagnostic(
          isPerm
            ? 'Sem permissão para registrar a solicitação em users/{uid} (permission-denied). Verifique se o arquivo firestore.rules atualizado foi publicado no Firestore.'
            : `Não foi possível enviar a solicitação de acesso (${rawCode || 'erro inesperado'}). Tente novamente.`,
          normalizedUserEmail,
          'envio da solicitação de acesso em users/{uid}',
          rawCode || 'submit-error',
          payloadJson
        )
      );
    } finally {
      setSubmittingRequest(false);
    }
  };

  const handleRefreshPendingStatus = async () => {
    if (!firebaseUser) return;
    await completeAuthorizedSignIn(firebaseUser, true);
  };

  const handleSignOut = async () => {
    await signOutFirebase().catch(() => {});
    firestoreService.clearReadCache();
    validatingUidRef.current = null;
    setViewMode('signin');
    setPendingAccount(null);
    setErrorDiagnostic(null);
    setInfoMessage(null);
    setStatusFeedback(null);
  };

  const isBusy = !authReady || googleSigningIn || validatingAccess;

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4 sm:p-6 relative overflow-hidden">
      {/* Atmosfera visual sutil */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          backgroundImage:
            'radial-gradient(circle at 20% 20%, rgba(56, 189, 248, 0.25), transparent 45%), radial-gradient(circle at 80% 80%, rgba(99, 102, 241, 0.28), transparent 45%)',
        }}
      />

      <div className="relative w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200/80 overflow-hidden">
        {/* Cabeçalho institucional */}
        <div className="bg-slate-900 px-8 pt-8 pb-7 text-center relative">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-indigo-500 to-sky-500 text-white flex items-center justify-center mx-auto mb-4 shadow-lg shadow-indigo-900/40">
            <School className="w-9 h-9" />
          </div>
          <h1 className="text-2xl font-extrabold text-white tracking-tight">EduScope 360</h1>
          <p className="text-xs font-medium text-sky-200/90 mt-1">
            Gestão Escolar, Frequência, Busca Ativa e Planejamento
          </p>
        </div>

        {/* ================================================================= */}
        {/* CASO B — SOLICITAÇÃO EM ANÁLISE                                   */}
        {/* ================================================================= */}
        {viewMode === 'pending_review' && pendingAccount && (
          <div className="p-7 sm:p-8 space-y-5">
            <div className="text-center space-y-2">
              <div className="w-14 h-14 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mx-auto">
                <Clock className="w-7 h-7" />
              </div>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 text-amber-800 text-[11px] font-bold border border-amber-200">
                Aguardando Aprovação
              </div>
              <h2 className="text-lg font-bold text-slate-900">Solicitação em Análise</h2>
              <p className="text-xs text-slate-500 leading-relaxed">
                Seu pedido de acesso foi recebido e aguarda liberação pela Direção da Unidade Escolar ou pelo Administrador Master.
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-2.5 text-xs">
              <div className="flex items-start gap-2.5">
                <User className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Nome Informado
                  </p>
                  <p className="font-bold text-slate-900 truncate">{pendingAccount.name}</p>
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <Mail className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    E-mail Google Autenticado
                  </p>
                  <p className="font-mono font-semibold text-indigo-700 break-all">
                    {pendingAccount.email || verifiedEmail}
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-2.5">
                <Building2 className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Unidade Escolar Solicitada
                  </p>
                  <p className="font-bold text-slate-800">
                    {resolveSchoolDisplayName(pendingAccount.schoolId)}
                  </p>
                </div>
              </div>
            </div>

            {statusFeedback && (
              <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900 font-medium leading-relaxed">
                {statusFeedback}
              </div>
            )}

            {errorDiagnostic && (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-2.5 text-xs text-rose-800">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  <p className="font-semibold">{errorDiagnostic.message}</p>
                  <p className="text-[11px] text-rose-700">
                    Etapa: {errorDiagnostic.stage}
                    {errorDiagnostic.errorCode ? ` (${errorDiagnostic.errorCode})` : ''}
                  </p>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleRefreshPendingStatus}
                disabled={refreshingStatus}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white font-bold text-sm shadow-md shadow-indigo-600/20 transition-all cursor-pointer disabled:cursor-not-allowed"
              >
                {refreshingStatus ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Verificando aprovação...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4" />
                    <span>Atualizar Status</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleSignOut}
                disabled={refreshingStatus}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-4 h-4" />
                <span>Sair</span>
              </button>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* CASO C — FORMULÁRIO "SOLICITAR ACESSO À UNIDADE ESCOLAR"          */}
        {/* ================================================================= */}
        {viewMode === 'request_form' && firebaseUser && (
          <form onSubmit={handleSubmitAccessRequest} className="p-7 sm:p-8 space-y-5">
            <div className="text-center space-y-1.5">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-bold border border-indigo-100">
                <UserPlus className="w-3.5 h-3.5" />
                Primeiro Acesso
              </div>
              <h2 className="text-lg font-bold text-slate-900 pt-1">
                Solicitar Acesso à Unidade Escolar
              </h2>
              <p className="text-xs text-slate-500 leading-relaxed">
                Confirme seus dados e selecione a unidade escolar. Sua solicitação será enviada para aprovação da direção ou do administrador.
              </p>
            </div>

            {errorDiagnostic && (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-start gap-2.5 text-xs text-rose-800">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div className="space-y-1.5 min-w-0 flex-1">
                  <p className="font-semibold leading-relaxed">{errorDiagnostic.message}</p>
                  <p className="text-[11px] text-rose-700">
                    Etapa: {errorDiagnostic.stage}
                    {errorDiagnostic.errorCode ? ` (${errorDiagnostic.errorCode})` : ''}
                  </p>
                  <p className="text-[11px] text-rose-700 break-all">
                    Banco Firestore: {errorDiagnostic.databaseId}
                  </p>
                  {errorDiagnostic.payloadJson && (
                    <div className="mt-1.5 rounded-xl bg-white/90 border border-rose-200 p-2.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-rose-700 mb-1">
                        Payload enviado (setDoc):
                      </p>
                      <pre className="text-[11px] font-mono text-rose-950 whitespace-pre-wrap break-all select-all">
                        {errorDiagnostic.payloadJson}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Nome Completo *
                </label>
                <input
                  type="text"
                  required
                  maxLength={180}
                  value={requestName}
                  onChange={e => setRequestName(e.target.value)}
                  placeholder="Digite seu nome completo"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 focus:outline-hidden text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  E-mail Google Verificado
                </label>
                <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-xs font-mono font-semibold text-slate-700">
                  <Mail className="w-4 h-4 text-indigo-500 shrink-0" />
                  <span className="truncate">{verifiedEmail}</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Unidade Escolar *
                </label>
                <select
                  required
                  value={requestSchoolId}
                  onChange={e => setRequestSchoolId(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl bg-white text-slate-900 font-medium focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 focus:outline-hidden"
                >
                  {availableSchools.map(sch => (
                    <option key={sch.id} value={sch.id}>
                      {sch.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 pt-1">
              <button
                type="submit"
                disabled={submittingRequest}
                className="w-full flex items-center justify-center gap-2 px-5 py-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white font-bold text-sm shadow-lg shadow-slate-900/15 transition-all cursor-pointer disabled:cursor-not-allowed"
              >
                {submittingRequest ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Enviando solicitação...</span>
                  </>
                ) : (
                  <>
                    <UserPlus className="w-4 h-4" />
                    <span>Enviar Solicitação de Acesso</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleSignOut}
                disabled={submittingRequest}
                className="w-full flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-slate-500 hover:text-rose-600 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sair e trocar conta Google</span>
              </button>
            </div>
          </form>
        )}

        {/* ================================================================= */}
        {/* TELA INICIAL DE LOGIN COM GOOGLE                                  */}
        {/* ================================================================= */}
        {viewMode === 'signin' && (
          <div className="p-7 sm:p-8 space-y-6">
            <div className="text-center space-y-1.5">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-bold border border-indigo-100">
                <ShieldCheck className="w-3.5 h-3.5" />
                Acesso Seguro por Conta Google
              </div>
              <h2 className="text-lg font-bold text-slate-900 pt-1">
                Entre com sua conta Google
              </h2>
              <p className="text-xs text-slate-500 leading-relaxed">
                Usuários pré-cadastrados pela escola ou já aprovados entram diretamente no painel. Novos servidores também podem solicitar acesso após autenticar com o Google.
              </p>
            </div>

            {errorDiagnostic && (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3.5 flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div className="text-xs text-rose-800 space-y-2 min-w-0 flex-1">
                  <p className="font-semibold leading-relaxed">{errorDiagnostic.message}</p>
                  <div className="rounded-xl bg-white/80 border border-rose-200/80 px-3 py-2 space-y-1 text-[11px] text-rose-900">
                    <p className="break-all">
                      <span className="font-bold">E-mail lido:</span> {errorDiagnostic.emailRead}
                    </p>
                    <p className="break-all">
                      <span className="font-bold">Banco Firestore:</span> {errorDiagnostic.databaseId}
                    </p>
                    <p className="break-words">
                      <span className="font-bold">Erro na etapa:</span> {errorDiagnostic.stage}
                      {errorDiagnostic.errorCode ? ` (${errorDiagnostic.errorCode})` : ''}
                    </p>
                  </div>
                  {errorDiagnostic.payloadJson && (
                    <div className="rounded-xl bg-white/90 border border-rose-200 p-2.5 max-h-48 overflow-y-auto">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-rose-700 mb-1">
                        Diagnóstico enviado (setDoc):
                      </p>
                      <pre className="text-[10px] font-mono text-rose-950 whitespace-pre-wrap break-all select-all">
                        {errorDiagnostic.payloadJson}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            )}

            {infoMessage && !errorDiagnostic && (
              <div className="rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 flex items-center gap-2.5 text-xs text-sky-800 font-medium">
                <Loader2 className="w-4 h-4 text-sky-600 animate-spin shrink-0" />
                <span>{infoMessage}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={isBusy}
              className="w-full flex items-center justify-center gap-3 px-5 py-3.5 rounded-2xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white font-bold text-sm shadow-lg shadow-slate-900/15 transition-all cursor-pointer disabled:cursor-not-allowed"
            >
              {isBusy ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>
                    {!authReady
                      ? 'Inicializando autenticação...'
                      : validatingAccess
                      ? 'Verificando acesso...'
                      : 'Conectando ao Google...'}
                  </span>
                </>
              ) : (
                <>
                  <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M12 5.04c1.69 0 3.21.58 4.41 1.72l3.31-3.31C17.72 1.59 15.1.5 12 .5 7.31.5 3.26 3.19 1.29 7.11l3.85 2.99C6.06 7.36 8.79 5.04 12 5.04z"
                    />
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.44c-.28 1.49-1.12 2.75-2.38 3.6l3.7 2.87c2.16-1.99 3.73-4.93 3.73-8.66z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.14 14.9A7.01 7.01 0 0 1 4.78 12c0-1.01.18-1.99.49-2.9L1.42 6.11A11.48 11.48 0 0 0 .5 12c0 1.86.44 3.62 1.23 5.18l3.41-2.28z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 23.5c3.24 0 5.96-1.07 7.95-2.91l-3.7-2.87c-1.03.69-2.35 1.1-4.25 1.1-3.21 0-5.94-2.17-6.91-5.09l-3.85 2.98C3.26 20.81 7.31 23.5 12 23.5z"
                    />
                  </svg>
                  <span>Entrar com Google</span>
                </>
              )}
            </button>

            {firebaseUser && !validatingAccess && (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs">
                <span className="flex items-center gap-2 text-slate-600 truncate">
                  <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{firebaseUser.email}</span>
                </span>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="text-rose-600 hover:text-rose-700 font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Trocar conta
                </button>
              </div>
            )}

            <div className="pt-2 border-t border-slate-100 space-y-2">
              <div className="flex items-start gap-2 text-[11px] text-slate-500">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                <span>
                  Acesso protegido por aprovação da gestão escolar, isolamento por unidade e auditoria LGPD.
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
