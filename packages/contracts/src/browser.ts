/** A CSP proíbe eval no navegador. Sem isto, o Zod testa se ele existe e cada página registra uma violação. */
import { config } from 'zod';

if (typeof window !== 'undefined') config({ jitless: true });
