import HomePage from '@/components/home/HomePage';
import FoodSilhouettesBackground from '@/components/FoodSilhouettesBackground';
import GettingStartedSection from '@/components/GettingStartedSection';

export default function Page() {
  return <HomePage heroBackground={<FoodSilhouettesBackground contained />}
    beforeFooter={<GettingStartedSection />} />;
}
