import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const apiKey = request.headers.get('x-api-key');
  const expectedKey = process.env.CRM_API_KEY;

  if (!expectedKey) {
    return NextResponse.json(
      { success: false, error: 'CRM_API_KEY is not configured' },
      { status: 500 }
    );
  }

  if (apiKey !== expectedKey) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized' },
      { status: 401 }
    );
  }

  try {
    const [{ data: products, error: prodErr }, { data: categories }] =
      await Promise.all([
        supabaseAdmin
          .from('products')
          .select(
            'id, title, slug, base_price, vendor_article, brand, image_url, category_id'
          )
          .order('title', { ascending: true }),
        supabaseAdmin.from('categories').select('id, name'),
      ]);

    if (prodErr) {
      return NextResponse.json(
        { success: false, error: prodErr.message },
        { status: 500 }
      );
    }

    const catMap = new Map(
      (categories || []).map((c) => [c.id, String(c.name || '')])
    );

    const items = (products || []).map((p) => ({
      id: p.id,
      title: String(p.title || '').trim(),
      sku: String(p.vendor_article || p.slug || '').trim() || null,
      price: Number(p.base_price) || 0,
      category: (p.category_id && catMap.get(p.category_id)) || 'B2B Каталог',
      brand: p.brand || null,
      imageUrl: p.image_url || null,
    }));

    return NextResponse.json({
      success: true,
      total: items.length,
      products: items,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
