// The one judge-mode tour of the app (the entry buttons start it, JudgeTour shows it).
import { TOUR_STEPS } from './steps';
import { createTourStore } from './tourStore';

export const zamaTour = createTourStore(TOUR_STEPS.length);
