import { redirect } from 'next/navigation';

/** No domínio único a raiz é do painel; os cartões ficam sempre em /cartoes. */
export default function Home() {
  redirect('/cartoes');
}
