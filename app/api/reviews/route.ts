import { createRouteHandlerClient } from '@supabase/auth-helpers-nextjs'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'

// Force dynamic so we can access cookies/session
export const dynamic = 'force-dynamic'

// GET: /api/reviews?bookingId=...&jobId=...&userId=...
export async function GET(request: Request) {
  try {
    // Use Next's cookies() directly and provide it to the auth helper
    const cookieStore = typeof cookies === 'function' ? cookies() : (cookies as any)
    console.log('[DEBUG GET /api/reviews] cookieStore shape:', cookieStore && typeof (cookieStore as any).get === 'function' ? 'has-get' : typeof cookieStore)
    const supabase = createRouteHandlerClient({ cookies: () => cookieStore })
    const url = new URL(request.url)
    const jobId = url.searchParams.get('jobId')
    const bookingId = url.searchParams.get('bookingId')
    const userId = url.searchParams.get('userId')

    let query = supabase
      .from('reviews')
      .select(`
        *,
        reviewer:profiles!reviewer_id ( id, full_name, avatar_url ),
        reviewee:profiles!reviewee_id ( id, full_name, avatar_url )
      `)

    if (jobId) query = query.eq('job_id', jobId)
    if (bookingId) query = query.eq('booking_id', bookingId)
    if (userId) query = query.or(`reviewer_id.eq.${userId},reviewee_id.eq.${userId}`)

    const { data, error } = await query.order('created_at', { ascending: false })

    if (error) {
      console.error('Supabase error GET /api/reviews:', error)
      return NextResponse.json({ error: 'Failed to fetch reviews' }, { status: 500 })
    }

    return NextResponse.json(data || [])
  } catch (err) {
    console.error('Unhandled error GET /api/reviews:', err)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}

// POST: create a new review (authenticated route)
export async function POST(request: Request) {
  try {
    // Use Next's cookies() directly and provide it to the auth helper
    const cookieStore = typeof cookies === 'function' ? cookies() : (cookies as any)
    console.log('[DEBUG POST /api/reviews] cookieStore shape:', cookieStore && typeof (cookieStore as any).get === 'function' ? 'has-get' : typeof cookieStore)
    const supabase = createRouteHandlerClient({ cookies: () => cookieStore })

    // Log content-type and authorization presence to help debug empty body issues
    console.log('[DEBUG POST /api/reviews] content-type:', request.headers.get('content-type'))
    console.log('[DEBUG POST /api/reviews] has Authorization:', !!request.headers.get('authorization'))

    // Also capture raw text to see exactly what the client sent (defensive)
    const rawText = await request.text().catch(() => '')
    let body: any = {}
    try {
      body = rawText ? JSON.parse(rawText) : {}
    } catch (e) {
      console.warn('[DEBUG POST /api/reviews] failed to parse JSON body, rawText length:', (rawText || '').length)
      body = {}
    }
    const { revieweeId, jobId, bookingId, rating, comment } = body || {}

    console.log('[DEBUG POST /api/reviews] Request body:', { revieweeId, jobId, bookingId, rating, comment })

    if (!revieweeId) {
      console.log('[DEBUG POST /api/reviews] Missing revieweeId:', { revieweeId, jobId, bookingId, rating, comment })
      return NextResponse.json({ error: 'revieweeId is required' }, { status: 400 })
    }
    if (typeof rating !== 'number' || rating < 1 || rating > 5) {
      console.log('[DEBUG POST /api/reviews] Invalid rating:', { rating, type: typeof rating })
      return NextResponse.json({ error: 'rating must be a number between 1 and 5' }, { status: 400 })
    }

    // Get authenticated user via cookies/session
    let user: any = null
    const { data: { user: sessionUser }, error: userErr } = await supabase.auth.getUser()
    console.log('[DEBUG POST /api/reviews] Auth user (from cookie):', sessionUser?.id, 'Error:', userErr)
    if (userErr) {
      console.error('Auth error POST /api/reviews:', userErr)
      // don't immediately return; we'll attempt fallback token extraction below
    }
    user = sessionUser || null

    // Fallback: if no session user, try extracting user id from Bearer token in Authorization header or body.accessToken
    if (!user) {
      const incomingAuth = request.headers.get('authorization') || ''
      const bodyAccessToken = (body as any)?.accessToken || null
      const token = incomingAuth.startsWith('Bearer ') ? incomingAuth.substring(7) : (bodyAccessToken || null)
      if (token) {
        try {
          const parts = token.split('.')
          if (parts.length === 3) {
            const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf-8'))
            if (payload?.sub) {
              user = { id: payload.sub }
              console.log('[DEBUG POST /api/reviews] Extracted user from Bearer token:', user.id)
            }
          }
        } catch (e) {
          console.warn('Failed to decode Bearer token in POST /api/reviews fallback:', e)
        }
      }
    }

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Prevent duplicates: same reviewer + job_id OR same reviewer + booking_id
    const dupQuery: any = { reviewer_id: user.id, reviewee_id: revieweeId }
    if (jobId) dupQuery.job_id = jobId
    if (bookingId) dupQuery.booking_id = bookingId

    const { data: existing, error: dupErr } = await supabase.from('reviews').select('id').match(dupQuery).maybeSingle()
    console.log('[DEBUG POST /api/reviews] Duplicate check query:', dupQuery, 'Result:', existing, 'Error:', dupErr)
    if (dupErr) {
      // If the duplicate check failed due to permissions or schema issues, log and continue
      console.warn('[DEBUG POST /api/reviews] duplicate check error (continuing):', dupErr)
    }
    if (existing) {
      return NextResponse.json({ error: 'You have already reviewed this item' }, { status: 400 })
    }

    const insertPayload = {
      reviewer_id: user.id,
      reviewee_id: revieweeId,
      job_id: jobId || null,
      booking_id: bookingId || null,
      rating,
      comment: comment || null,
    }
    console.log('[DEBUG POST /api/reviews] Insert payload:', insertPayload)

    const { data, error } = await supabase
      .from('reviews')
      .insert([insertPayload])
      .select(`
        *,
        reviewer:profiles!reviewer_id ( id, full_name, avatar_url ),
        reviewee:profiles!reviewee_id ( id, full_name, avatar_url )
      `)
      .single()

    console.log('[DEBUG POST /api/reviews] Insert result - Data:', data, 'Error:', error)

    if (error) {
      console.error('Supabase insert error POST /api/reviews:', error)
        const serializable = {
          code: (error as any)?.code || null,
          message: (error as any)?.message || String(error),
          details: (error as any)?.details || null,
          hint: (error as any)?.hint || null,
          status: (error as any)?.status || null,
        }
        console.error('Serialized error for client:', JSON.stringify(serializable))
      return NextResponse.json({ error: 'Failed to create review', details: serializable }, { status: 500 })
    }

    return NextResponse.json(data)
  } catch (err) {
    console.error('Unhandled error POST /api/reviews:', err)
    const errMsg = err instanceof Error ? err.message : String(err)
    const errStack = err instanceof Error ? err.stack : ''
    console.error('Error details:', { message: errMsg, stack: errStack })
      const serialized = {
        message: errMsg,
        type: err instanceof Error ? 'Error' : typeof err,
      }
      return NextResponse.json({ error: 'Server error', details: serialized }, { status: 500 })
  }
}