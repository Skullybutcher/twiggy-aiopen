import HomePage from '@/components/home/HomePage';
import FoodSilhouettesBackground from '@/components/FoodSilhouettesBackground';

export default function Page() {
  return <HomePage heroBackground={<FoodSilhouettesBackground contained />} />;
}
