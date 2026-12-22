import { getPlacementRequestContext, orderErrorResponse, placeOrder, restPlacementInput } from '@/services/orders';
import { getOrderRequestUser, listOrders } from '@/services/orders';

export async function GET(request: Request): Promise<Response> {
  try {
    const userId = await getOrderRequestUser(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    return Response.json(await listOrders(userId), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return orderErrorResponse(error); }
}
export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await getPlacementRequestContext(request);
    if (!auth) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const body = await request.text();
    const input = restPlacementInput.parse(body.trim() ? JSON.parse(body) : {});
    const { idempotent, ...order } = await placeOrder(auth.userId, { ...input, tokenSpendLimit: auth.tokenSpendLimit });
    return Response.json(order, { status: idempotent ? 200 : 201 });
  } catch (error: unknown) { return orderErrorResponse(error); }
}
