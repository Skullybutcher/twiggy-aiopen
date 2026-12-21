import { CartConcurrencyError, clearCart, DishNotFoundError, GuardrailError, setCartItem, viewCart } from '@/services/cart';
import { assertSameOrigin, authErrorResponse, getSessionUser } from '@/services/auth';
import { ProfileNotFoundError } from '@/services/profile';
import { authenticateBearerToken } from '@/services/tokens';

type Operation = 'view' | 'set' | 'delete';

async function handle(request: Request, operation: Operation): Promise<Response> {
  try {
    const bearer = await authenticateBearerToken(request);
    const session = bearer ? null : await getSessionUser(request);
    const userId = bearer?.userId ?? session?.userId;
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (session && operation !== 'view') assertSameOrigin(request);
    if (operation === 'view') return Response.json(await viewCart(userId));
    if (operation === 'set') return Response.json(await setCartItem(userId, await request.json()));
    const params = new URL(request.url).searchParams;
    if (params.getAll('dishId').length > 1) return Response.json({ error: 'Invalid input' }, { status: 400 });
    const dishId = params.get('dishId');
    return Response.json(dishId !== null ? await setCartItem(userId, { dishId, quantity: 0 }) : await clearCart(userId));
  } catch (error: unknown) {
    if (error instanceof GuardrailError) {
      return Response.json({ error: { reasonCode: error.reasonCode, message: error.message, details: error.details } }, { status: 422 });
    }
    if (error instanceof DishNotFoundError || error instanceof ProfileNotFoundError) return Response.json({ error: error.message }, { status: 404 });
    if (error instanceof CartConcurrencyError) return Response.json({ error: error.message }, { status: 409 });
    const response = authErrorResponse(error);
    return response.status === 500 ? Response.json({ error: 'Cart unavailable' }, { status: 500 }) : response;
  }
}

export async function GET(request: Request): Promise<Response> { return handle(request, 'view'); }
export async function POST(request: Request): Promise<Response> { return handle(request, 'set'); }
export async function PATCH(request: Request): Promise<Response> { return handle(request, 'set'); }
export async function DELETE(request: Request): Promise<Response> { return handle(request, 'delete'); }
