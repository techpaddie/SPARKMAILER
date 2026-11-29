import { Router } from 'express';
import { complaintGet, unsubscribeGet, unsubscribeOneClickPost } from './unsubscribe.controller';

const router = Router();

router.get('/complaint', complaintGet);
router.get('/', unsubscribeGet);
router.post('/', unsubscribeOneClickPost);

export default router;

