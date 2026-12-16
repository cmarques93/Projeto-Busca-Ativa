import React, { useState, useEffect, useRef } from 'react';
import {
  School,
  ShieldCheck,
  AlertCircle,
  LogOut,
  CheckCircle2,
  Loader2,
  Mail,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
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

const UNAUTHORIZED_EMAIL_MESSAGE =
  'E-mail não encontrado na lista da escola. Solicite à gestão o cadastro deste e-mail Google no Gerenciador Central → Usuários.';

interface LoginErrorDiagnostic {
  message: string;
  emailRead: string;
  databaseId: string;
  stage: string;
  errorCode?: string;
  attemptedFirestoreDocId?: string;
  attemptedRole?: string;
  attemptedSchoolId?: string;
  attemptedLinkedFromId?: string;
  attemptedPayloadSummary?: string;
}

interface LoginScreenProps {
  onLoginSuccess: (session: UserSession) => void;
  firebaseUser?: FirebaseUser | null;
  authReady?: boolean;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  onLoginSuccess,
  firebaseUser = null,
  authReady = true,
}) => {
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [validatingAccess, setValidatingAccess] = useState(false);
  const [errorDiagnostic, setErrorDiagnostic] = useState<LoginErrorDiagnostic | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const validatingUidRef = useRef<string | null>(null);

  const isFirebaseVerified = Boolean(firebaseUser && firebaseUser.emailVerified && firebaseUser.email);

  const buildDiagnostic = (
    message: string,
    emailRead: string,
    stage: string,
    errorCode?: string,
    attemptedLinkInfo?: {
      firestoreDocId?: string;
      role?: string;
      schoolId?: string;
      linkedFromId?: string;
      payloadSummary?: string;
    }
  ): LoginErrorDiagnostic => ({
    message,
    emailRead: emailRead || '(não informado pelo Google)',
    databaseId: getConnectedFirestoreDatabaseId(),
    stage,
    errorCode,
    attemptedFirestoreDocId: attemptedLinkInfo?.firestoreDocId,
    attemptedRole: attemptedLinkInfo?.role,
    attemptedSchoolId: attemptedLinkInfo?.schoolId,
    attemptedLinkedFromId: attemptedLinkInfo?.linkedFromId,
    attemptedPayloadSummary: attemptedLinkInfo?.payloadSummary,
  });

  const completeAuthorizedSignIn = async (fbUser: FirebaseUser) => {
    // Passo A: Normaliza o e-mail retornado pelo Google Auth
    const rawEmail = (fbUser.email || '').trim();
    const normalizedEmail = normalizeEmail(rawEmail).trim().toLowerCase();
    if (!fbUser.uid || !normalizedEmail) {
      await signOutFirebase().catch(() => {});
      setErrorDiagnostic(
        buildDiagnostic(
          UNAUTHORIZED_EMAIL_MESSAGE,
          rawEmail || '(vazio)',
          'validação do e-mail Google'
        )
      );
      return;
    }

    setValidatingAccess(true);
    setErrorDiagnostic(null);
    setInfoMessage('Validando credenciais institucionais...');

    let activeStage = 'leitura do vínculo em users/{uid}';
    let lastAttemptedLinkInfo:
      | {
          firestoreDocId?: string;
          role?: string;
          schoolId?: string;
          linkedFromId?: string;
          payloadSummary?: string;
        }
      | undefined;

    try {
      // Passos B, C e D:
      // B) getDoc(/users/{uid})
      // C) Se não existir, consulta filtrada where('email', '==', normalizedEmail) (e fallback exato)
      // D) await setDoc(/users/{uid}) criando vínculo definitivo ANTES de ler escola ou gravar audit_logs
      const resolution = await firestoreService.resolveGoogleUserLogin(
        fbUser.uid,
        rawEmail,
        fbUser.displayName,
        fbUser.photoURL
      );

      if (!resolution.authorized || !resolution.user) {
        await signOutFirebase().catch(() => {});
        firestoreService.clearReadCache();
        setInfoMessage(null);

        const failedStage = resolution.stageLabel || 'busca de pré-cadastro em users';

        if (resolution.reason === 'permission_denied') {
          setErrorDiagnostic(
            buildDiagnostic(
              `Falha de permissão ao consultar ou vincular o cadastro no banco de dados (${resolution.errorCode || 'permission-denied'}). Verifique se o arquivo firestore.rules atualizado foi publicado no banco Firestore correto.`,
              rawEmail,
              failedStage,
              resolution.errorCode || 'permission-denied',
              resolution.attemptedLinkInfo
            )
          );
        } else if (resolution.reason === 'connection_error' || resolution.reason === 'error') {
          setErrorDiagnostic(
            buildDiagnostic(
              `Falha de conexão ou banco incorreto ao consultar cadastro no banco (${resolution.errorCode || 'erro de comunicação'}). Verifique a internet e a configuração do banco Firestore em produção.`,
              rawEmail,
              failedStage,
              resolution.errorCode,
              resolution.attemptedLinkInfo
            )
          );
        } else if (resolution.reason === 'inactive') {
          setErrorDiagnostic(
            buildDiagnostic(
              `O e-mail ${normalizedEmail} foi localizado, mas está inativo no sistema. Solicite à direção ou coordenação a reativação do acesso.`,
              rawEmail,
              failedStage,
              'account-inactive',
              resolution.attemptedLinkInfo
            )
          );
        } else {
          setErrorDiagnostic(
            buildDiagnostic(
              `E-mail não encontrado na lista da escola (${normalizedEmail}). Solicite à gestão o cadastro deste e-mail Google no Gerenciador Central → Usuários.`,
              rawEmail,
              failedStage,
              'not-registered',
              resolution.attemptedLinkInfo
            )
          );
        }
        return;
      }

      const account = resolution.user;
      lastAttemptedLinkInfo = {
        firestoreDocId:
          resolution.firestoreDocId || String(account.linkedFromId || account.id || ''),
        role: String(account.role ?? ''),
        schoolId: String(account.schoolId ?? ''),
        linkedFromId: String(account.linkedFromId ?? ''),
      };
      const isSuperAdmin = account.role === 'super_admin' || account.isUniversal === true;

      // Passo E.1: Somente APÓS /users/{uid} estar gravado no banco, carrega os dados da escola (/schools/{schoolId})
      activeStage = 'leitura da escola';
      setInfoMessage('Carregando unidade escolar...');

      let resolvedSchools: SchoolType[] = storageService.getSchools();
      const preliminarySchoolId = isSuperAdmin
        ? (account.defaultSchoolId ||
            account.schoolId ||
            storageService.getActiveSchoolId() ||
            resolvedSchools[0]?.id ||
            DEFAULT_SCHOOL_ID)
        : (account.schoolId || DEFAULT_SCHOOL_ID);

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
        const sCode = String(schoolErr?.code || '').toLowerCase();
        const sMsg = String(schoolErr?.message || schoolErr || '').toLowerCase();
        if (sCode.includes('permission-denied') || sMsg.includes('missing or insufficient permissions')) {
          throw schoolErr;
        }
        // Usa cache local apenas em falha transitória de rede/offline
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

      // Garante que o login SEMPRE inicia no Ano Letivo Vigente da escola (padrão 2026)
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

      // Passo E.2: Registro em audit_logs estritamente isolado e não-bloqueante para nunca impedir o acesso à Tela Inicial
      try {
        const auditSchoolId = isSuperAdmin ? targetSchool.id : (account.schoolId || DEFAULT_SCHOOL_ID);
        Promise.resolve(
          registrarAuditoria(
            resolution.linkedNow ? 'VINCULO_PRIMEIRO_ACESSO_GOOGLE' : 'LOGIN_GOOGLE',
            'autenticacao',
            fbUser.uid,
            resolution.linkedNow
              ? `Primeiro acesso Google vinculado automaticamente ao cadastro escolar${account.linkedFromId ? ` (origem: ${account.linkedFromId})` : ''}.`
              : 'Autenticação realizada via Conta Google institucional.',
            {
              schoolId: auditSchoolId,
              userRole: account.role,
              operatorName: session.name,
            }
          )
        ).catch(auditErr => {
          console.warn('[LGPD Auditoria] Falha não-bloqueante ao gravar audit_logs após login:', auditErr);
        });
      } catch (auditErr) {
        console.warn('[LGPD Auditoria] Falha não-bloqueante ao disparar audit_logs após login:', auditErr);
      }

      onLoginSuccess(session);
    } catch (err: any) {
      console.error(`Erro ao validar acesso Google [${activeStage}]:`, err);
      await signOutFirebase().catch(() => {});
      setInfoMessage(null);
      const rawCode = String(err?.code || '').trim();
      const lowerCode = rawCode.toLowerCase();
      const lowerMsg = String(err?.message || err || '').toLowerCase();
      if (lowerCode.includes('permission-denied') || lowerMsg.includes('missing or insufficient permissions')) {
        setErrorDiagnostic(
          buildDiagnostic(
            'Falha de permissão ao consultar ou gravar dados no Firestore (permission-denied). Verifique as regras publicadas e o vínculo da escola.',
            rawEmail,
            activeStage,
            rawCode || 'permission-denied',
            lastAttemptedLinkInfo
          )
        );
      } else {
        setErrorDiagnostic(
          buildDiagnostic(
            `Falha de conexão ao consultar cadastro no banco (${rawCode || 'erro inesperado'}). Tente novamente em instantes.`,
            rawEmail,
            activeStage,
            rawCode || 'unknown-error',
            lastAttemptedLinkInfo
          )
        );
      }
    } finally {
      setValidatingAccess(false);
    }
  };

  // Se o navegador já possuir uma sessão Google verificada ativa, valida automaticamente
  useEffect(() => {
    if (!authReady || !isFirebaseVerified || !firebaseUser) {
      validatingUidRef.current = null;
      return;
    }
    if (validatingUidRef.current === firebaseUser.uid) return;
    validatingUidRef.current = firebaseUser.uid;
    completeAuthorizedSignIn(firebaseUser);
  }, [authReady, isFirebaseVerified, firebaseUser?.uid]);

  const handleGoogleSignIn = async () => {
    setErrorDiagnostic(null);
    setInfoMessage(null);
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
            UNAUTHORIZED_EMAIL_MESSAGE,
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

  const handleSwitchGoogleAccount = async () => {
    await signOutFirebase().catch(() => {});
    validatingUidRef.current = null;
    setErrorDiagnostic(null);
    setInfoMessage(null);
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

        {/* Corpo de autenticação exclusiva Google */}
        <div className="p-7 sm:p-8 space-y-6">
          <div className="text-center space-y-1.5">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-bold border border-indigo-100">
              <ShieldCheck className="w-3.5 h-3.5" />
              Acesso Seguro por Conta Google
            </div>
            <h2 className="text-lg font-bold text-slate-900 pt-1">
              Entre com seu e-mail institucional ou cadastrado
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              Seu perfil, unidade escolar e permissões são reconhecidos automaticamente após a autenticação com o Google.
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
                  {errorDiagnostic.attemptedFirestoreDocId !== undefined && (
                    <p className="break-all">
                      <span className="font-bold">firestoreDocId encontrado:</span>{' '}
                      {errorDiagnostic.attemptedFirestoreDocId || '(nenhum)'}
                    </p>
                  )}
                  {(errorDiagnostic.attemptedRole !== undefined ||
                    errorDiagnostic.attemptedSchoolId !== undefined ||
                    errorDiagnostic.attemptedLinkedFromId !== undefined) && (
                    <>
                      <p className="break-all">
                        <span className="font-bold">role tentado:</span>{' '}
                        {errorDiagnostic.attemptedRole || '(vazio)'}
                      </p>
                      <p className="break-all">
                        <span className="font-bold">schoolId tentado:</span>{' '}
                        {errorDiagnostic.attemptedSchoolId || '(vazio)'}
                      </p>
                      <p className="break-all">
                        <span className="font-bold">linkedFromId tentado:</span>{' '}
                        {errorDiagnostic.attemptedLinkedFromId || '(vazio)'}
                      </p>
                      {errorDiagnostic.attemptedPayloadSummary && (
                        <div className="pt-1 border-t border-rose-200/70">
                          <p className="font-bold mb-0.5">Campos enviados (chaves e tipos):</p>
                          <p className="font-mono text-[10px] leading-snug break-all text-rose-950 bg-rose-50/80 rounded-lg p-1.5 border border-rose-200/60">
                            {errorDiagnostic.attemptedPayloadSummary}
                          </p>
                        </div>
                      )}
                    </>
                  )}
                </div>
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
                    ? 'Verificando cadastro...'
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
                onClick={handleSwitchGoogleAccount}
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
                No primeiro acesso, sua conta Google será vinculada automaticamente ao seu cadastro escolar com auditoria LGPD.
              </span>
            </div>
            <p className="text-[11px] text-slate-400 text-center">
              Ainda não tem acesso? Solicite à direção ou coordenação o cadastro do seu e-mail Google.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
