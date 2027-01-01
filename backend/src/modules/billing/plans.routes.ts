import { Router } from 'express';
import { listPlans } from './billing.controller';

const router = Router();
router.get('/', listPlans);
export default router;
