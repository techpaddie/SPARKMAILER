import { Router } from 'express';
import { complaintGet, complaintPost, unsubscribeGet, unsubscribeOneClickPost } from './unsubscribe.controller';

const router = Router();

router.get('/complaint', complaintGet);
router.post('/complaint', complaintPost);
router.get('/', unsubscribeGet);
router.post('/', unsubscribeOneClickPost);

export default router;

