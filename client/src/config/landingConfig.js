export const WAITLIST_ONLY = process.env.REACT_APP_WAITLIST_ONLY === 'true';
export const API_BASE = (process.env.REACT_APP_API_BASE || 'http://localhost:3001').replace(/\/+$/, '');
export const SHOW_STUDIO_NAV_LINK = false; // Set false before public launch to hide "Open Studio" from the public nav
export const FOUNDER_EMAIL = 'founder@shadowqa.example'; // TODO: replace with real founder email

// TODO: cite source before enabling any numeric statistic in The Problem section
export const PROBLEM_STATS = null;

export const PRICING_CONFIG = {
  currency: 'USD',
  overageMultiplier: null, // TODO: set overage multiplier (e.g. 1.25)
  overageRatePerMinute: null, // TODO: set overage per-minute rate
  tiers: [
    {
      id: 'starter',
      name: 'Starter',
      minutesPerMonth: 2000,
      bonusMinutes: 0,
      monthlyPrice: null, // TODO: set price
      description: 'For small recruitment desks getting started with full-call QA.',
      popular: false,
      ctaLabel: 'Start free audit',
    },
    {
      id: 'growth',
      name: 'Growth',
      minutesPerMonth: 15000,
      bonusMinutes: 250,
      monthlyPrice: null, // TODO: set price
      description: 'For growing staffing and BPO teams auditing daily call volume.',
      popular: true,
      ctaLabel: 'Start free audit',
    },
    {
      id: 'scale',
      name: 'Scale',
      minutesPerMonth: 100000,
      bonusMinutes: 0,
      monthlyPrice: null, // TODO: set price
      description: 'For high-volume operations with strict complianceSLAs.',
      popular: false,
      ctaLabel: 'Start free audit',
    },
    {
      id: 'enterprise',
      name: 'Enterprise',
      minutesPerMonth: null,
      bonusMinutes: 0,
      monthlyPrice: 'Custom',
      description: 'For volumes beyond 100,000 audible minutes a month.',
      popular: false,
      ctaLabel: 'Talk to us',
    },
  ],
};
