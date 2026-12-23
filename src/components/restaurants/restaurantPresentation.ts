import { useEffect, useState } from 'react';

const dietLabels = { veg: 'Veg', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-veg' };

type Profile = {
  city: string | null;
  diet: keyof typeof dietLabels;
  allergens: string[];
  defaultBudget: number;
};

export function useRestaurantProfile() {
  const [profile, setProfile] = useState<Profile | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/profile', { cache: 'no-store', signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((next) => { if (!controller.signal.aborted) setProfile(next); })
      .catch(() => { /* Restaurant data and controls are available without the profile readout. */ });
    return () => controller.abort();
  }, []);

  return profile;
}

export function profileReadout(profile: Profile) {
  const exclusions = profile.allergens.map((allergen) => allergen.replaceAll('_', ' ')).join(', ');
  return [dietLabels[profile.diet], exclusions && `Avoid ${exclusions}`].filter(Boolean).join(' · ');
}
