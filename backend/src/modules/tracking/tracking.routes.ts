import { Router } from 'express';
import { clickRedirect, openPixel } from './tracking.controller';

const router = Router();

router.get('/open.gif', openPixel);
router.get('/click', clickRedirect);

export default router;
