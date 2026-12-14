import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, LayoutGrid } from 'lucide-react';
import { InfoTooltip } from './InfoTooltip';
import {
  ArchivedYearReadOnlyBanner,
  GlobalAcademicYearSelector,
} from '../contexts/AcademicYearContext';

export type ModuleCardTone =
  | 'indigo'
  | 'blue'
  | 'emerald'
  | 'slate'
  | 'rose'
  | 'amber'
  | 'teal'
  | 'purple'
  | 'sky';

export interface ModuleTabItem {
  id: string;
  label: string;
  description?: string;
  subtitle?: string;
  actionLabel?: string;
  tone?: ModuleCardTone;
  icon?: React.ReactNode;
  badge?: string | number;
  badgeTone?: 'neutral' | 'warning' | 'danger' | 'success';
  title?: string;
  onPrefetch?: () => void;
}

interface ModuleHeaderShellProps {
  icon: React.ReactNode;
  title: string;
  hubSubtitle?: string;
  helpTitle?: string;
  helpContent?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  tabs?: ModuleTabItem[];
  activeTabId?: string;
  onSelectTab?: (id: string) => void;
  hideYearSelector?: boolean;
  hideArchivedBanner?: boolean;
}

interface ToneStyles {
  iconBox: string;
  ctaText: string;
  hoverBorder: string;
  activeIconBox: string;
}

const TONE_STYLES: Record<ModuleCardTone, ToneStyles> = {
  indigo: {
    iconBox: 'bg-indigo-50/90 border-indigo-100 text-indigo-600 group-hover:bg-indigo-600 group-hover:border-indigo-600 group-hover:text-white',
    ctaText: 'text-indigo-600',
    hoverBorder: 'hover:border-indigo-300',
    activeIconBox: 'bg-indigo-50 text-indigo-600',
  },
  blue: {
    iconBox: 'bg-blue-50/90 border-blue-100 text-blue-600 group-hover:bg-blue-600 group-hover:border-blue-600 group-hover:text-white',
    ctaText: 'text-blue-600',
    hoverBorder: 'hover:border-blue-300',
    activeIconBox: 'bg-blue-50 text-blue-600',
  },
  emerald: {
    iconBox: 'bg-emerald-50/90 border-emerald-100 text-emerald-600 group-hover:bg-emerald-600 group-hover:border-emerald-600 group-hover:text-white',
    ctaText: 'text-emerald-600',
    hoverBorder: 'hover:border-emerald-300',
    activeIconBox: 'bg-emerald-50 text-emerald-600',
  },
  slate: {
    iconBox: 'bg-slate-100/90 border-slate-200/80 text-slate-700 group-hover:bg-slate-800 group-hover:border-slate-800 group-hover:text-white',
    ctaText: 'text-slate-800',
    hoverBorder: 'hover:border-slate-400',
    activeIconBox: 'bg-slate-100 text-slate-700',
  },
  rose: {
    iconBox: 'bg-rose-50/90 border-rose-100 text-rose-600 group-hover:bg-rose-600 group-hover:border-rose-600 group-hover:text-white',
    ctaText: 'text-rose-600',
    hoverBorder: 'hover:border-rose-300',
    activeIconBox: 'bg-rose-50 text-rose-600',
  },
  amber: {
    iconBox: 'bg-amber-50/90 border-amber-100 text-amber-600 group-hover:bg-amber-600 group-hover:border-amber-600 group-hover:text-white',
    ctaText: 'text-amber-700',
    hoverBorder: 'hover:border-amber-300',
    activeIconBox: 'bg-amber-50 text-amber-700',
  },
  teal: {
    iconBox: 'bg-teal-50/90 border-teal-100 text-teal-600 group-hover:bg-teal-600 group-hover:border-teal-600 group-hover:text-white',
    ctaText: 'text-teal-700',
    hoverBorder: 'hover:border-teal-300',
    activeIconBox: 'bg-teal-50 text-teal-700',
  },
  purple: {
    iconBox: 'bg-purple-50/90 border-purple-100 text-purple-600 group-hover:bg-purple-600 group-hover:border-purple-600 group-hover:text-white',
    ctaText: 'text-purple-700',
    hoverBorder: 'hover:border-purple-300',
    activeIconBox: 'bg-purple-50 text-purple-700',
  },
  sky: {
    iconBox: 'bg-sky-50/90 border-sky-100 text-sky-600 group-hover:bg-sky-600 group-hover:border-sky-600 group-hover:text-white',
    ctaText: 'text-sky-700',
    hoverBorder: 'hover:border-sky-300',
    activeIconBox: 'bg-sky-50 text-sky-700',
  },
};

const FALLBACK_TONE_ORDER: ModuleCardTone[] = [
  'indigo',
  'blue',
  'emerald',
  'slate',
  'amber',
  'rose',
  'teal',
  'purple',
  'sky',
];

function getHubGridClass(count: number): string {
  if (count <= 2) return 'grid-cols-1 md:grid-cols-2';
  if (count === 3) return 'grid-cols-1 md:grid-cols-3';
  if (count === 4) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';
  if (count <= 6) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';
  return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';
}

function getCounterToneClass(tone?: ModuleTabItem['badgeTone']): string {
  switch (tone) {
    case 'danger':
      return 'text-rose-600 bg-rose-50 border-rose-200/80';
    case 'warning':
      return 'text-amber-700 bg-amber-50 border-amber-200/80';
    case 'success':
      return 'text-emerald-700 bg-emerald-50 border-emerald-200/80';
    default:
      return 'text-slate-600 bg-slate-100 border-slate-200/80';
  }
}

function getInlineCounterToneClass(tone?: ModuleTabItem['badgeTone']): string {
  switch (tone) {
    case 'danger':
      return 'text-rose-600';
    case 'warning':
      return 'text-amber-700';
    case 'success':
      return 'text-emerald-700';
    default:
      return 'text-slate-500';
  }
}

/**
 * Estrutura padrão de navegação por Módulo (Hub em Cards → Função Limpa):
 * - Quando `activeTabId === 'hub'`, exibe diretamente no canvas o título do módulo + subtítulo
 *   e os cards brancos espaçosos com ícone colorido, descrição clara e rodapé de ação com seta.
 * - Quando uma função está aberta (`activeTabId !== 'hub'`), oculta todos os demais cards do topo
 *   e mantém apenas uma barra superior enxuta com botão "Voltar", breadcrumb e seletor "Funções".
 */
export const ModuleHeaderShell: React.FC<ModuleHeaderShellProps> = ({
  icon,
  title,
  hubSubtitle,
  helpTitle,
  helpContent,
  meta,
  actions,
  tabs,
  activeTabId,
  onSelectTab,
  hideYearSelector = false,
  hideArchivedBanner = false,
}) => {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!switcherOpen) return;
    const handleClickOutside = (ev: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(ev.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setSwitcherOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [switcherOpen]);

  const hasTabs = Boolean(tabs && tabs.length > 0 && onSelectTab);
  const isHubView = hasTabs && (!activeTabId || activeTabId === 'hub');
  const activeTab = hasTabs ? tabs!.find(t => t.id === activeTabId) : undefined;
  const activeTone = activeTab?.tone ? TONE_STYLES[activeTab.tone] : TONE_STYLES.indigo;

  // =========================================================================
  // MODO 1: PÁGINA DO MÓDULO (HUB EM CARDS LIMPOS E ESPAÇOSOS)
  // =========================================================================
  if (hasTabs && isHubView) {
    const isManyCards = tabs!.length >= 7;
    const resolvedHelp = helpContent || hubSubtitle;

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight leading-tight">
              {title}
            </h1>
            {resolvedHelp && (
              <InfoTooltip
                title={helpTitle || title}
                content={resolvedHelp}
                icon="help"
              />
            )}
            {meta && (
              <div className="flex items-center gap-1.5 text-xs text-slate-500">
                {meta}
              </div>
            )}
          </div>

          {(!hideYearSelector || actions) && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!hideYearSelector && <GlobalAcademicYearSelector compact label="Ano Letivo" />}
              {actions}
            </div>
          )}
        </div>

        {!hideArchivedBanner && <ArchivedYearReadOnlyBanner compact />}

        <nav
          aria-label={`Funções de ${title}`}
          className={`grid ${isManyCards ? 'gap-4' : 'gap-5'} ${getHubGridClass(tabs!.length)}`}
        >
          {tabs!.map((tab, idx) => {
            const toneKey: ModuleCardTone =
              tab.tone || FALLBACK_TONE_ORDER[idx % FALLBACK_TONE_ORDER.length];
            const tone = TONE_STYLES[toneKey];
            const hasCounter =
              tab.badge !== undefined && tab.badge !== null && tab.badge !== '';
            const cardText = tab.description || tab.subtitle;

            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab!(tab.id)}
                onMouseEnter={tab.onPrefetch}
                onFocus={tab.onPrefetch}
                title={tab.title || tab.label}
                className={`group bg-white rounded-2xl border border-slate-200/90 ${
                  isManyCards ? 'p-5 min-h-[196px]' : 'p-6 min-h-[232px]'
                } text-left shadow-2xs transition-all duration-150 hover:shadow-md ${
                  tone.hoverBorder
                } hover:-translate-y-0.5 cursor-pointer flex flex-col justify-between focus-visible:outline-2 focus-visible:outline-indigo-600`}
              >
                <div className="w-full">
                  <div className="flex items-start justify-between gap-3 w-full">
                    <span
                      className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${tone.iconBox}`}
                    >
                      {tab.icon || <LayoutGrid className="w-5 h-5" />}
                    </span>

                    {hasCounter && (
                      <span
                        className={`px-2 py-0.5 rounded-lg border text-[11px] font-bold tabular-nums whitespace-nowrap ${getCounterToneClass(
                          tab.badgeTone
                        )}`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </div>

                  <h2
                    className={`${
                      isManyCards ? 'text-[15px] mt-4' : 'text-base mt-5'
                    } font-bold text-slate-900 leading-snug`}
                  >
                    {tab.label}
                  </h2>

                  {cardText && (
                    <p
                      className={`text-xs sm:text-[13px] text-slate-500 mt-2 leading-relaxed ${
                        isManyCards ? 'line-clamp-2' : 'line-clamp-3'
                      }`}
                    >
                      {cardText}
                    </p>
                  )}
                </div>

                <div
                  className={`${
                    isManyCards ? 'mt-5 pt-3.5' : 'mt-6 pt-4'
                  } border-t border-slate-100/90 flex items-center justify-between gap-2 w-full text-xs font-bold ${
                    tone.ctaText
                  }`}
                >
                  <span className="truncate">{tab.actionLabel || 'Abrir'}</span>
                  <ArrowRight className="w-4 h-4 shrink-0 transition-transform group-hover:translate-x-1" />
                </div>
              </button>
            );
          })}
        </nav>
      </div>
    );
  }

  // =========================================================================
  // MODO 2: FUNÇÃO LIMPA (SEM GRID DE CARDS NO TOPO) OU MÓDULO DE TELA ÚNICA
  // =========================================================================
  return (
    <div className="space-y-2.5">
      <div className="bg-white rounded-xl border border-slate-200 px-3.5 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {hasTabs && (
            <>
              <button
                type="button"
                onClick={() => onSelectTab!('hub')}
                title={`Voltar para os cards de ${title}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-indigo-50 hover:text-indigo-700 border border-slate-200 hover:border-indigo-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Voltar</span>
              </button>
              <span className="h-5 w-px bg-slate-200 shrink-0 hidden sm:inline-block" aria-hidden="true" />
            </>
          )}

          <div className="flex items-center gap-2 min-w-0">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${activeTone.activeIconBox}`}
            >
              {activeTab?.icon || icon}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              {hasTabs && activeTab && (
                <>
                  <button
                    type="button"
                    onClick={() => onSelectTab!('hub')}
                    className="hidden md:inline text-xs font-medium text-slate-500 hover:text-indigo-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {title}
                  </button>
                  <ChevronRight className="hidden md:inline w-3.5 h-3.5 text-slate-300 shrink-0" />
                </>
              )}
              <h1 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight leading-snug truncate">
                {activeTab ? activeTab.label : title}
              </h1>
              {helpContent && (
                <InfoTooltip
                  title={helpTitle || title}
                  content={helpContent}
                  icon="help"
                />
              )}
              {meta && (
                <div className="hidden xl:flex items-center gap-1.5 text-xs text-slate-500">
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  {meta}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!hideYearSelector && <GlobalAcademicYearSelector compact label="Ano Letivo" />}
          {actions}

        {hasTabs && tabs!.length > 1 && (
          <div className="relative" ref={switcherRef}>
            <button
              type="button"
              onClick={() => setSwitcherOpen(prev => !prev)}
              aria-expanded={switcherOpen}
              title={`Alternar função em ${title}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 hover:border-slate-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <LayoutGrid className="w-3.5 h-3.5 text-slate-500" />
              <span className="hidden sm:inline">Funções</span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                  switcherOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {switcherOpen && (
              <div className="absolute right-0 mt-1.5 w-64 bg-white rounded-xl border border-slate-200 shadow-lg py-1.5 z-40">
                <button
                  type="button"
                  onClick={() => {
                    setSwitcherOpen(false);
                    onSelectTab!('hub');
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-semibold text-indigo-700 hover:bg-indigo-50 flex items-center gap-2 cursor-pointer border-b border-slate-100 mb-1"
                >
                  <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
                  <span>Ver tudo ({tabs!.length})</span>
                </button>
                <div className="max-h-80 overflow-y-auto py-0.5">
                  {tabs!.map(tab => {
                    const isActive = tab.id === activeTabId;
                    const hasCounter =
                      tab.badge !== undefined && tab.badge !== null && tab.badge !== '';
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setSwitcherOpen(false);
                          onSelectTab!(tab.id);
                        }}
                        onMouseEnter={tab.onPrefetch}
                        className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                          isActive
                            ? 'bg-indigo-50 text-indigo-900 font-bold'
                            : 'text-slate-700 hover:bg-slate-50 font-medium'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className={isActive ? 'text-indigo-600' : 'text-slate-400'}>
                            {tab.icon}
                          </span>
                          <span className="truncate">{tab.label}</span>
                        </span>
                        {hasCounter && (
                          <span
                            className={`text-[11px] font-bold tabular-nums shrink-0 ${getInlineCounterToneClass(
                              tab.badgeTone
                            )}`}
                          >
                            {tab.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
      {!hideArchivedBanner && <ArchivedYearReadOnlyBanner compact />}
    </div>
  );
};

interface ModuleSubTabsProps {
  tabs: ModuleTabItem[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  rightContent?: React.ReactNode;
  helpTitle?: string;
  helpContent?: React.ReactNode;
}

/**
 * Controle interno enxuto (Nível 2) para alternar visões dentro de uma função já aberta.
 */
export const ModuleSubTabs: React.FC<ModuleSubTabsProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  rightContent,
  helpTitle,
  helpContent,
}) => {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl border border-slate-200/80">
          {tabs.map(tab => {
            const isActive = tab.id === activeTabId;
            const hasCounter =
              tab.badge !== undefined && tab.badge !== null && tab.badge !== '';

            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                title={tab.title || tab.label}
                aria-current={isActive ? 'page' : undefined}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-white text-indigo-700 font-bold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 font-medium'
                }`}
              >
                {tab.icon && (
                  <span className={isActive ? 'text-indigo-600' : 'text-slate-400'}>
                    {tab.icon}
                  </span>
                )}
                <span>{tab.label}</span>
                {hasCounter && (
                  <span
                    className={`text-[11px] font-bold tabular-nums ${
                      isActive ? 'text-indigo-600' : getInlineCounterToneClass(tab.badgeTone)
                    }`}
                  >
                    ({tab.badge})
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {helpContent && (
          <InfoTooltip
            title={helpTitle || 'Sobre esta seção'}
            content={helpContent}
            icon="help"
          />
        )}
      </div>

      {rightContent && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {rightContent}
        </div>
      )}
    </div>
  );
};
