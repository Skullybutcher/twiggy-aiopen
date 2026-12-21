import { getOrder, getOrderRequestUser, orderErrorResponse } from '@/services/orders';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const userId = await getOrderRequestUser(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await context.params;
    return Response.json(await getOrder(userId, id));
  } catch (error: unknown) {
    return orderErrorResponse(error);
  }
}
