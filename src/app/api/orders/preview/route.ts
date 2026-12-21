import { getPlacementRequestContext, orderErrorResponse, previewOrder } from '@/services/orders';
export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await getPlacementRequestContext(request);
    if (!auth) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const body = await request.text();
    return Response.json(await previewOrder(auth.userId, body.trim() ? JSON.parse(body) : {}), { status: 201 });
  } catch (error: unknown) { return orderErrorResponse(error); }
}
