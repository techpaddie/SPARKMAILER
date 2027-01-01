import { Router } from 'express';
import { getPublicSupport } from './public-support.controller';

const router = Router();
router.get('/', getPublicSupport);
export default router;
