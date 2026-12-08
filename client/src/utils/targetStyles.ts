import type { TargetCondition, TargetStatus, TargetType } from '@twse/shared';

export interface TargetStyleMeta {
  label: string;
  shortLabel: string;
  stroke: string;
  badgeClass: string;
}

export const TARGET_TYPE_STYLES: Record<TargetType, TargetStyleMeta> = {
  entry_long: {
    label: '做多進場',
    shortLabel: '做多',
    stroke: '#f87171',
    badgeClass: 'bg-red-500/15 text-red-400 border-red-500/40',
  },
  entry_short: {
    label: '放空進場',
    shortLabel: '放空',
    stroke: '#4ade80',
    badgeClass: 'bg-green-500/15 text-green-400 border-green-500/40',
  },
  take_profit: {
    label: '停利目標',
    shortLabel: '停利',
    stroke: '#fbbf24',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  },
  stop_loss: {
    label: '停損價位',
    shortLabel: '停損',
    stroke: '#f43f5e',
    badgeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/50',
  },
  breakout: {
    label: '突破壓力',
    shortLabel: '突破',
    stroke: '#fb923c',
    badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
  },
  breakdown: {
    label: '跌破支撐',
    shortLabel: '跌破',
    stroke: '#2dd4bf',
    badgeClass: 'bg-teal-500/15 text-teal-300 border-teal-500/40',
  },
  custom: {
    label: '自訂警示',
    shortLabel: '自訂',
    stroke: '#38bdf8',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
  },
};

export const ALL_TARGET_TYPES: readonly TargetType[] = [
  'entry_long',
  'entry_short',
  'take_profit',
  'stop_loss',
  'breakout',
  'breakdown',
  'custom',
];

export function formatConditionSymbol(condition: TargetCondition): string {
  return condition === 'gte' ? '>=' : '<=';
}

export function formatConditionLabel(condition: TargetCondition): string {
  return condition === 'gte' ? '>= 高於或等於' : '<= 低於或等於';
}

export function getTargetStatusMeta(status: TargetStatus): {
  label: string;
  badgeClass: string;
  barClass: string;
} {
  switch (status) {
    case 'TRIGGERED':
      return {
        label: '已觸發',
        badgeClass: 'bg-red-500/20 text-red-300 border-red-500/50',
        barClass: 'bg-red-500',
      };
    case 'NEAR':
      return {
        label: '逼近中',
        badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/50',
        barClass: 'bg-amber-400',
      };
    case 'WATCHING':
      return {
        label: '監控中',
        badgeClass: 'bg-slate-700/60 text-slate-300 border-slate-600',
        barClass: 'bg-sky-500/70',
      };
  }
}

export function getPriceColorClass(change: number): string {
  if (change > 0) return 'text-[#ef4444]';
  if (change < 0) return 'text-[#22c55e]';
  return 'text-gray-400';
}

export function getRelativePriceColorClass(price: number, referencePrice: number): string {
  if (price > referencePrice) return 'text-[#ef4444]';
  if (price < referencePrice) return 'text-[#22c55e]';
  return 'text-slate-200';
}
